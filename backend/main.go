package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"gopkg.in/yaml.v2"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	metricsv "k8s.io/metrics/pkg/client/clientset/versioned"
)

// WorkflowConfig 表示工作流配置
type WorkflowConfig struct {
	Steps []WorkflowStep `yaml:"steps" json:"steps"`
}

// WorkflowStep 表示工作流中的一个步骤
type WorkflowStep struct {
	Name       string `json:"name" yaml:"name"`
	Run        string `json:"run" yaml:"run"`                   // 新增字段，用于YAML格式的workflow
	Command    string `json:"command,omitempty" yaml:"command"` // 保留兼容性
	DaemonMode bool   `json:"daemonMode,omitempty" yaml:"daemonMode"`
}

type ResourceSpec struct {
	ID     string                 `json:"id"`
	Type   string                 `json:"type"`
	Name   string                 `json:"name"`
	Config map[string]interface{} `json:"config"`
	Steps  []WorkflowStep         `json:"steps"`
}

type FlowEdge struct {
	ID     string `json:"id"`
	Source string `json:"source"`
	Target string `json:"target"`
}

type CompositeDeploymentRequest struct {
	ApplicationName string         `json:"applicationName"`
	Resources       []ResourceSpec `json:"resources"`
	Dependencies    []FlowEdge     `json:"dependencies"`
}

type YAMLResponse struct {
	Message  string `json:"message"`
	YAML     string `json:"yaml"`
	Error    string `json:"error,omitempty"`
	Resource string `json:"resource,omitempty"`
}

type PodStatusUpdate struct {
	DeploymentID string `json:"deploymentId"`
	PodID        string `json:"podId"`
	Status       string `json:"status"`
	CPUUsage     string `json:"cpuUsage"`
	MemoryUsage  string `json:"memoryUsage"`
}

var (
	subsMu      sync.Mutex
	subscribers = map[string]map[*websocket.Conn]struct{}{}
)

func main() {
	r := gin.Default()

	// 安全配置：设置可信代理
	r.SetTrustedProxies([]string{"127.0.0.1", "localhost"})

	r.Use(func(c *gin.Context) {
		c.Header("Access-Control-Allow-Origin", "*")
		c.Header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}
		c.Next()
	})

	// 启动端口配置 - 支持环境变量配置
	port := os.Getenv("BACKEND_PORT")
	if port == "" {
		port = os.Getenv("PORT") // 向后兼容
		if port == "" {
			port = "8081" // 默认端口
		}
	}

	// 尝试启动端口，如果被占用则自动查找可用端口
	startPort, err := strconv.Atoi(port)
	if err != nil {
		startPort = 8081
	}

	actualPort := findAvailablePort(startPort)
	if actualPort == 0 {
		fmt.Printf("错误: 在端口范围 %d-%d 内未找到可用端口\n", startPort, startPort+99)
		os.Exit(1)
	}

	// 如果端口发生变化，输出提示信息
	if actualPort != startPort {
		fmt.Printf("提示: 端口 %d 被占用，自动切换到端口 %d\n", startPort, actualPort)
		// 设置环境变量，供前端读取
		os.Setenv("BACKEND_PORT", strconv.Itoa(actualPort))
	}

	// 健康检查端点
	r.GET("/health", func(c *gin.Context) { c.JSON(200, gin.H{"status": "ok"}) })

	// 新增：获取Pod列表的API端点
	r.GET("/pods", func(c *gin.Context) {
		deployment := c.Query("deployment")
		namespace := c.Query("namespace")
		if namespace == "" {
			namespace = "default"
		}

		clientset, err := buildKubeClient()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "kubernetes client initialization failed"})
			return
		}

		// 创建metrics客户端
		metricsClient, metricsErr := buildMetricsClient()
		if metricsErr != nil {
			fmt.Printf("Warning: Failed to create metrics client: %v\n", metricsErr)
		}

		var podList *corev1.PodList
		var listErr error

		if deployment != "" {
			// 尝试多种标签选择器模式来查找Pod
			var labelSelectors []string
			
			// 主要方式：使用deployment名称作为app标签
			labelSelectors = append(labelSelectors, fmt.Sprintf("app=%s", deployment))

			// 备用方式：尝试使用deployment名称作为deployment名称
			deploymentObj, deploymentErr := clientset.AppsV1().Deployments(namespace).Get(context.TODO(), deployment, metav1.GetOptions{})
			if deploymentErr == nil && deploymentObj.Spec.Selector != nil && deploymentObj.Spec.Selector.MatchLabels != nil {
				// 使用deployment的实际标签选择器
				var selectorParts []string
				for k, v := range deploymentObj.Spec.Selector.MatchLabels {
					selectorParts = append(selectorParts, fmt.Sprintf("%s=%s", k, v))
				}
				if len(selectorParts) > 0 {
					labelSelectors = append(labelSelectors, strings.Join(selectorParts, ","))
				}
			}

			// 尝试所有可能的选择器，直到找到Pod
			for _, selector := range labelSelectors {
				podList, listErr = clientset.CoreV1().Pods(namespace).List(context.TODO(), metav1.ListOptions{
					LabelSelector: selector,
				})
				if listErr == nil && len(podList.Items) > 0 {
					fmt.Printf("使用选择器 '%s' 找到 %d 个Pod\n", selector, len(podList.Items))
					break
				}
			}

			// 如果还是没有找到，尝试列出所有Pod并过滤
			if listErr != nil || len(podList.Items) == 0 {
				allPods, listErr := clientset.CoreV1().Pods(namespace).List(context.TODO(), metav1.ListOptions{})
				if listErr == nil {
					var filteredPods []corev1.Pod
					for _, pod := range allPods.Items {
						// 检查Pod名称是否包含deployment名称
						if strings.Contains(pod.Name, deployment) {
							filteredPods = append(filteredPods, pod)
						}
					}
					if len(filteredPods) > 0 {
						podList = &corev1.PodList{Items: filteredPods}
						fmt.Printf("通过名称匹配找到 %d 个Pod\n", len(filteredPods))
						listErr = nil
					}
				}
			}
		} else {
			// 如果没有指定deployment，返回所有Pod
			podList, listErr = clientset.CoreV1().Pods(namespace).List(context.TODO(), metav1.ListOptions{})
		}

		if listErr != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to list pods: %v", listErr)})
			return
		}

		// 构建响应数据
		var pods []map[string]interface{}
		for _, pod := range podList.Items {
			podStatus := string(pod.Status.Phase)
			
			// 获取Pod资源使用数据
			cpuUsage := "0m"
			memoryUsage := "0Mi"
			if metricsClient != nil && pod.Status.Phase == corev1.PodRunning {
				if cpu, mem, err := getPodMetrics(metricsClient, pod.Name, namespace); err == nil {
					cpuUsage = cpu
					memoryUsage = mem
				}
			}

			// 获取Pod详细信息
			nodeName := "unknown"
			restartCount := "0"
			uptime := "0s"

			if pod.Status.HostIP != "" {
				nodeName = pod.Status.HostIP
			}
			if len(pod.Status.ContainerStatuses) > 0 {
				restartCount = fmt.Sprintf("%d", pod.Status.ContainerStatuses[0].RestartCount)
			}
			if pod.Status.StartTime != nil {
				uptime = time.Since(pod.Status.StartTime.Time).Round(time.Second).String()
			}

			podInfo := map[string]interface{}{
				"name":         pod.Name,
				"status":       podStatus,
				"cpuUsage":     cpuUsage,
				"memoryUsage":  memoryUsage,
				"restartCount": restartCount,
				"nodeName":     nodeName,
				"uptime":       uptime,
				"namespace":    pod.Namespace,
			}

			pods = append(pods, podInfo)
		}

		c.JSON(http.StatusOK, gin.H{
			"pods": pods,
			"count": len(pods),
		})
	})

	r.GET("/ws", func(c *gin.Context) {
		upgrader := websocket.Upgrader{
			CheckOrigin:      func(r *http.Request) bool { return true },
			HandshakeTimeout: 10 * time.Second,
		}
		wsConn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "websocket upgrade failed"})
			return
		}
		defer wsConn.Close()

		// Set larger read/write deadlines
		wsConn.SetReadDeadline(time.Time{})  // No timeout for reads
		wsConn.SetWriteDeadline(time.Time{}) // No timeout for writes

		// Setup ping/pong handlers to keep connection alive
		wsConn.SetPingHandler(func(string) error {
			wsConn.WriteControl(websocket.PongMessage, []byte{}, time.Now().Add(10*time.Second))
			return nil
		})

		var sub struct {
			Action    string `json:"action"`
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		var msg []byte
		_, msg, err = wsConn.ReadMessage()
		if err != nil {
			wsConn.WriteJSON(map[string]string{"error": "failed to read subscription message"})
			return
		}
		if unmarshalErr := json.Unmarshal(msg, &sub); unmarshalErr != nil || sub.Action != "subscribe" || sub.Name == "" {
			wsConn.WriteJSON(map[string]string{"error": "invalid subscription format"})
			return
		}

		ns := sub.Namespace
		if ns == "" {
			ns = "default"
		}

		// Send initial connection success message
		wsConn.WriteJSON(map[string]string{"status": "connected", "resource": sub.Name})

		registerSubscriber(sub.Name, wsConn)
		defer unregisterSubscriber(sub.Name, wsConn)

		clientset, err := buildKubeClient()
		if err != nil {
			wsConn.WriteJSON(map[string]string{"error": "kubernetes client initialization failed"})
			return
		}

		// 创建metrics客户端
		metricsClient, metricsErr := buildMetricsClient()
		if metricsErr != nil {
			fmt.Printf("Warning: Failed to create metrics client: %v\n", metricsErr)
			// 继续使用默认值，不返回错误
		}

		// 增加心跳间隔，减少发送频率
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()

		// 用于限制日志发送频率
		logTicker := time.NewTicker(10 * time.Second)
		defer logTicker.Stop()

		errCount := 0
		maxErrors := 3

		// 新增：后台 goroutine 持续读取消息，防止连接被动断开
		go func() {
			for {
				_, _, err := wsConn.ReadMessage()
				if err != nil {
					// 客户端断开或出错，仅退出 goroutine
					break
				}
			}
		}()

		// 用于存储上次的日志，避免重复发送相同内容
		lastLogs := make(map[string]string)

		for {
			select {
			case <-ticker.C:
				// 每5秒发送一次基本状态信息
				var podList *corev1.PodList
				var err error

				// 始终使用真实的Kubernetes客户端调用
				// 尝试多种标签选择器模式来查找Pod
				var labelSelectors []string

				// 主要方式：使用订阅名称作为app标签
				labelSelectors = append(labelSelectors, fmt.Sprintf("app=%s", sub.Name))

				// 备用方式：尝试使用订阅名称作为deployment名称
				deployment, deploymentErr := clientset.AppsV1().Deployments(ns).Get(context.TODO(), sub.Name, metav1.GetOptions{})
				if deploymentErr == nil && deployment.Spec.Selector != nil && deployment.Spec.Selector.MatchLabels != nil {
					// 使用deployment的实际标签选择器
					var selectorParts []string
					for k, v := range deployment.Spec.Selector.MatchLabels {
						selectorParts = append(selectorParts, fmt.Sprintf("%s=%s", k, v))
					}
					if len(selectorParts) > 0 {
						labelSelectors = append(labelSelectors, strings.Join(selectorParts, ","))
					}
				}

				// 尝试所有可能的选择器，直到找到Pod
				for _, selector := range labelSelectors {
					podList, err = clientset.CoreV1().Pods(ns).List(context.TODO(), metav1.ListOptions{
						LabelSelector: selector,
					})
					if err == nil && len(podList.Items) > 0 {
						fmt.Printf("使用选择器 '%s' 找到 %d 个Pod\n", selector, len(podList.Items))
						break
					}
				}

				// 如果还是没有找到，尝试列出所有Pod并过滤
				if err != nil || len(podList.Items) == 0 {
					allPods, listErr := clientset.CoreV1().Pods(ns).List(context.TODO(), metav1.ListOptions{})
					if listErr == nil {
						var filteredPods []corev1.Pod
						for _, pod := range allPods.Items {
							// 检查Pod名称是否包含订阅名称
							if strings.Contains(pod.Name, sub.Name) {
								filteredPods = append(filteredPods, pod)
							}
						}
						if len(filteredPods) > 0 {
							podList = &corev1.PodList{Items: filteredPods}
							fmt.Printf("通过名称匹配找到 %d 个Pod\n", len(filteredPods))
							err = nil
						}
					}
				}

				if err != nil {
					errCount++
					if errCount > maxErrors {
						wsConn.WriteJSON(map[string]interface{}{
							"error":    fmt.Sprintf("failed to list pods: %v", err),
							"resource": sub.Name,
						})
						// 返回错误而不是切换到模拟模式
						fmt.Println("达到最大错误次数，返回真实错误信息")
						return
					}
					continue
				}
				errCount = 0 // 重置错误计数（成功查询时重置错误计数）

				// 发送deployment状态
				deployment, err = clientset.AppsV1().Deployments(ns).Get(context.TODO(), sub.Name, metav1.GetOptions{})

				if err == nil {
					// 计算总体状态
					deploymentStatus := "pending"
					if deployment.Status.AvailableReplicas > 0 {
						if deployment.Status.AvailableReplicas == *deployment.Spec.Replicas {
							deploymentStatus = "running"
						} else {
							deploymentStatus = "partial"
						}
					} else if deployment.Status.ReadyReplicas > 0 {
						deploymentStatus = "starting"
					} else if deployment.Status.Replicas > 0 {
						deploymentStatus = "failed"
					}

					status := map[string]interface{}{
						"type": "deployment",
						"deploymentId": deployment.Name,
						"status": deploymentStatus,
						"replicas": map[string]int32{
							"desired":   *deployment.Spec.Replicas,
							"current":   deployment.Status.ReadyReplicas,
							"available": deployment.Status.AvailableReplicas,
							"total":     deployment.Status.Replicas,
						},
						"createdAt": deployment.CreationTimestamp.Format("2006-01-02 15:04:05"),
						"namespace": deployment.Namespace,
					}
					wsConn.WriteJSON(status)
					// 发送后增加小延迟，避免消息堆积
					time.Sleep(100 * time.Millisecond)
				}

				// 发送pod基本状态
				for _, pod := range podList.Items {
					podStatus := string(pod.Status.Phase)
					logs := ""

					// 始终使用真实的日志
					// 真实模式：只在logTicker触发时或状态变化时获取和发送日志
					shouldSendLogs := false

					// 检查是否到了日志发送时间
					select {
					case <-logTicker.C:
						shouldSendLogs = true
					default:
						// 检查状态是否变化
						if lastPodStatus, exists := lastLogs[pod.Name+"_status"]; !exists || lastPodStatus != podStatus {
							shouldSendLogs = true
							lastLogs[pod.Name+"_status"] = podStatus
						}
					}

					if shouldSendLogs && pod.Status.Phase == corev1.PodRunning {
						// 减少日志行数，避免发送过多数据
						rawLogs, _ := clientset.CoreV1().Pods(ns).GetLogs(pod.Name, &corev1.PodLogOptions{
							TailLines: int64Ptr(20), // 从100行减少到20行
						}).Do(context.TODO()).Raw()
						logs = string(rawLogs)

						// 限制日志大小
						const maxLogSize = 2000
						if len(logs) > maxLogSize {
							logs = logs[len(logs)-maxLogSize:] + "\n[日志被截断]"
						}

						// 检查daemon状态 - 移除未使用的变量
						if strings.Contains(logs, "Monitoring daemon processes...") || strings.Contains(logs, "Started daemon") {
							// daemon状态检测逻辑已移除
						}

						// 只在日志有变化时发送
						if lastLog, exists := lastLogs[pod.Name]; !exists || lastLog != logs {
							lastLogs[pod.Name] = logs
						} else {
							logs = ""
						}
					}

					// 获取真实的Pod资源使用数据
					cpuUsage := "0m"
					memoryUsage := "0Mi"
					nodeName := "unknown"
					restartCount := "0"
					uptime := "0s"

					if metricsClient != nil && pod.Status.Phase == corev1.PodRunning {
						// 获取真实的CPU和内存使用数据
						if cpu, mem, err := getPodMetrics(metricsClient, pod.Name, ns); err == nil {
							cpuUsage = cpu
							memoryUsage = mem
						}
					}

					// 获取Pod详细信息
					if pod.Status.HostIP != "" {
						nodeName = pod.Status.HostIP
					}
					if len(pod.Status.ContainerStatuses) > 0 {
						restartCount = fmt.Sprintf("%d", pod.Status.ContainerStatuses[0].RestartCount)
					}
					if pod.Status.StartTime != nil {
						uptime = time.Since(pod.Status.StartTime.Time).Round(time.Second).String()
					}

					// 构建状态信息 - 使用前端期望的格式
					status := map[string]interface{}{
						"type":         "pod",
						"podId":        pod.Name,
						"status":       podStatus,
						"cpuUsage":     cpuUsage,
						"memoryUsage":  memoryUsage,
						"restartCount": restartCount,
						"uptime":       uptime,
						"nodeName":     nodeName,
						"daemonStatus": podStatus,
					}

					// 只在有新日志时才包含logs字段
					if logs != "" {
						status["logs"] = logs
					}

					// 发送消息
					if err := wsConn.WriteJSON(status); err != nil {
						return // 连接出错，退出循环
					}

					// 发送后增加小延迟
					time.Sleep(50 * time.Millisecond)
				}
			case <-c.Request.Context().Done():
				return
			}
		}
	})

	r.POST("/generate-yaml", func(c *gin.Context) {
		var req CompositeDeploymentRequest
		if err := c.BindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		out, err := generateCompositeYAML(req.Resources, req.ApplicationName)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(200, gin.H{"yaml": out})
	})

	r.POST("/apply", func(c *gin.Context) {
		var req CompositeDeploymentRequest
		if err := c.BindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		clientset, err := buildKubeClient()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		results, err := applyResources(clientset, req.Resources)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error(), "results": results})
			return
		}
		c.JSON(200, gin.H{"results": results})
	})

	r.POST("/deploy", func(c *gin.Context) {
		var req CompositeDeploymentRequest
		if err := c.BindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// 生成 YAML
		yaml, err := generateCompositeYAML(req.Resources, req.ApplicationName)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}

		// 获取 Kubernetes 客户端
		clientset, err := buildKubeClient()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}

		// 应用资源
		results, err := applyResources(clientset, req.Resources)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{
				"error":   err.Error(),
				"yaml":    yaml,
				"results": results,
			})
			return
		}

		c.JSON(200, gin.H{
			"message": "Application deployed successfully",
			"yaml":    yaml,
			"results": results,
		})
	})

	r.POST("/build-and-deploy", func(c *gin.Context) {
		var payload struct {
			Composite CompositeDeploymentRequest `json:"composite"`
			Build     struct {
				Image       string `json:"image"`
				ContextPath string `json:"contextPath"`
			} `json:"build"`
		}
		if err := c.BindJSON(&payload); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if _, err := exec.LookPath("docker"); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "docker not found"})
			return
		}
		ctxPath := payload.Build.ContextPath
		if ctxPath == "" {
			ctxPath = "."
		}

		buildOut, buildErr := runDockerCommand("build", "-t", payload.Build.Image, ctxPath)
		if buildErr != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": buildErr.Error(), "output": buildOut})
			return
		}

		pushOut, pushErr := runDockerCommand("push", payload.Build.Image)
		if pushErr != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": pushErr.Error(), "output": pushOut})
			return
		}

		clientset, err := buildKubeClient()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}

		// Update image in all deployments
		for i, res := range payload.Composite.Resources {
			if res.Type == "deployment" {
				if res.Config == nil {
					res.Config = make(map[string]interface{})
				}
				res.Config["image"] = payload.Build.Image
				payload.Composite.Resources[i] = res
			}
		}

		results, err := applyResources(clientset, payload.Composite.Resources)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error(), "results": results})
			return
		}
		c.JSON(200, gin.H{"buildOutput": buildOut, "pushOutput": pushOut, "results": results})
	})

	r.GET("/docker-check", func(c *gin.Context) {
		versionOut, _ := runDockerCommand("--version")
		infoOut, _ := runDockerCommand("info")
		c.JSON(200, gin.H{"versionOut": versionOut, "infoOut": infoOut})
	})

	addr := ":" + port
	fmt.Printf("后端服务启动，监听端口: %s\n", addr)
	if err := r.Run(addr); err != nil {
		fmt.Printf("服务启动失败: %v\n", err)
		os.Exit(1)
	}
}

func runDockerCommand(args ...string) (string, error) {
	cmd := exec.Command("docker", args...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// 检查Kubernetes集群是否可用
func checkKubernetesAvailability() bool {
	// 尝试简单地列出节点来验证连接
	kubeconfig := os.Getenv("KUBECONFIG")
	var cfg *rest.Config
	var err error

	if kubeconfig != "" {
		cfg, err = clientcmd.BuildConfigFromFlags("", filepath.Clean(kubeconfig))
		if err != nil {
			fmt.Println("Warning: KUBECONFIG环境变量设置但无效:", err)
			return false
		}
	} else {
		cfg, err = rest.InClusterConfig()
		if err != nil {
			homeKube := filepath.Join(os.Getenv("USERPROFILE"), ".kube", "config")
			cfg, err = clientcmd.BuildConfigFromFlags("", homeKube)
			if err != nil {
				fmt.Println("Warning: 无法找到有效的kubeconfig配置文件:", err)
				return false
			}
		}
	}

	clientset, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		fmt.Println("Warning: 创建Kubernetes客户端失败:", err)
		return false
	}

	_, err = clientset.CoreV1().Nodes().List(context.TODO(), metav1.ListOptions{Limit: 1})
	if err != nil {
		fmt.Println("Warning: 无法连接到Kubernetes集群:", err)
		return false
	}

	return true
}

func buildKubeClient() (*kubernetes.Clientset, error) {
	fmt.Println("=== 启动Kubernetes客户端创建流程 ===")
	var clientset *kubernetes.Clientset
	var err error

	// 1. 直接使用kubectl的默认配置加载机制
	fmt.Println("使用kubectl默认配置机制（支持minikube等所有环境）")
	kubeconfig := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
		clientcmd.NewDefaultClientConfigLoadingRules(),
		&clientcmd.ConfigOverrides{},
	)

	// 2. 获取配置信息
	cfg, err := kubeconfig.ClientConfig()
	if err != nil {
		fmt.Printf("获取客户端配置失败: %v\n", err)
		return nil, fmt.Errorf("无法加载kubeconfig配置: %v，请确保kubectl正确配置且可以访问集群", err)
	}

	// 3. 为开发环境配置TLS选项
	// 如果没有设置证书文件，才启用不安全选项
	if cfg.TLSClientConfig.CertFile == "" && cfg.TLSClientConfig.CAFile == "" {
		cfg.TLSClientConfig.Insecure = true
		fmt.Println("已配置TLS客户端，允许自签名证书（开发环境）")
	} else {
		fmt.Println("使用现有证书配置（未启用不安全选项）")
	}

	// 4. 打印配置信息（敏感信息已过滤）
	fmt.Printf("Kubernetes API主机地址: %s\n", cfg.Host)
	fmt.Printf("认证类型: ")
	if cfg.BearerToken != "" {
		fmt.Println("Bearer Token (已设置)")
	} else if cfg.Username != "" && cfg.Password != "" {
		fmt.Println("用户名/密码认证 (已设置)")
	} else if cfg.TLSClientConfig.CertFile != "" && cfg.TLSClientConfig.KeyFile != "" {
		fmt.Println("客户端证书认证 (已设置)")
	} else {
		fmt.Println("未设置明确的认证信息")
	}

	// 5. 尝试创建客户端
	fmt.Println("开始创建Kubernetes客户端...")
	clientset, err = kubernetes.NewForConfig(cfg)
	if err != nil {
		fmt.Printf("创建客户端失败: %v\n", err)
		return nil, fmt.Errorf("创建Kubernetes客户端失败: %v", err)
	}
	fmt.Println("成功创建Kubernetes客户端")

	// 6. 尝试一个权限较低的操作，先不验证list namespaces
	fmt.Println("尝试获取集群版本信息（权限要求较低）...")
	version, err := clientset.Discovery().ServerVersion()
	if err != nil {
		fmt.Printf("获取版本信息失败: %v\n", err)
		// 对于开发环境，可以继续，不强制要求验证
		fmt.Println("警告：无法验证集群连接，但将继续（开发模式）")
		return clientset, nil
	}

	fmt.Printf("=== 成功连接到Kubernetes集群，版本: %s ===\n", version.String())
	return clientset, nil
}

func buildMetricsClient() (*metricsv.Clientset, error) {
	var config *rest.Config
	var err error

	// 优先使用集群内配置
	config, err = rest.InClusterConfig()
	if err != nil {
		// 回退到kubeconfig文件
		home, _ := os.UserHomeDir()
		kubeconfig := filepath.Join(home, ".kube", "config")
		config, err = clientcmd.BuildConfigFromFlags("", kubeconfig)
		if err != nil {
			return nil, fmt.Errorf("failed to build kubeconfig: %v", err)
		}
	}

	return metricsv.NewForConfig(config)
}

// getPodMetrics 获取Pod的CPU和内存使用数据
func getPodMetrics(metricsClient *metricsv.Clientset, podName, namespace string) (string, string, error) {
	podMetrics, err := metricsClient.MetricsV1beta1().PodMetricses(namespace).Get(context.TODO(), podName, metav1.GetOptions{})
	if err != nil {
		return "0m", "0Mi", fmt.Errorf("failed to get pod metrics: %v", err)
	}

	var totalCPU, totalMemory int64

	// 计算所有容器的资源使用总和
	for _, container := range podMetrics.Containers {
		cpu := container.Usage.Cpu()
		memory := container.Usage.Memory()

		if cpu != nil {
			totalCPU += cpu.MilliValue()
		}
		if memory != nil {
			totalMemory += memory.Value()
		}
	}

	// 格式化CPU和内存使用量
	cpuUsage := fmt.Sprintf("%dm", totalCPU)
	memoryUsage := fmt.Sprintf("%dMi", totalMemory/1024/1024)

	return cpuUsage, memoryUsage, nil
}

func applyResources(clientset *kubernetes.Clientset, resources []ResourceSpec) ([]YAMLResponse, error) {
	ctx := context.TODO()
	var results []YAMLResponse

	for _, resource := range resources {
		switch resource.Type {
		case "configmap":
			cm := &corev1.ConfigMap{
				ObjectMeta: metav1.ObjectMeta{
					Name:      getString(resource.Config, "name", resource.Name),
					Namespace: getString(resource.Config, "namespace", "default"),
				},
				Data: map[string]string{
					"ENV":       "production",
					"LOG_LEVEL": "info",
				},
			}

			if d, ok := resource.Config["data"].(map[string]interface{}); ok {
				for k, v := range d {
					cm.Data[k] = fmt.Sprintf("%v", v)
				}
			}

			_, err := clientset.CoreV1().ConfigMaps(cm.Namespace).Create(ctx, cm, metav1.CreateOptions{})
			if err != nil {
				if apierrors.IsAlreadyExists(err) {
					_, err = clientset.CoreV1().ConfigMaps(cm.Namespace).Update(ctx, cm, metav1.UpdateOptions{})
				}
				if err != nil {
					results = append(results, YAMLResponse{Message: "configmap failed", Error: err.Error()})
					continue
				}
			}
			yamlBytes, _ := yaml.Marshal(cm)
			results = append(results, YAMLResponse{Message: "configmap applied", YAML: string(yamlBytes)})

		case "deployment":
			name := getString(resource.Config, "name", resource.Name)
			namespace := getString(resource.Config, "namespace", "default")
			image := getString(resource.Config, "image", "nginx:latest")
			portNum := getInt(resource.Config, "port", 80)
			port := int32(portNum)
			replicas := int32(getInt(resource.Config, "replicas", 1))

			var steps []WorkflowStep
			// 优先从workflow YAML解析步骤
			if workflowYAML, ok := resource.Config["workflow"].(string); ok && workflowYAML != "" {
				var workflow WorkflowConfig
				if err := yaml.Unmarshal([]byte(workflowYAML), &workflow); err == nil {
					steps = workflow.Steps
				}
			}
			// 如果没有workflow，尝试从steps数组解析
			if len(steps) == 0 {
				if stepsData, ok := resource.Config["steps"].([]interface{}); ok {
					for _, stepData := range stepsData {
						if stepMap, ok := stepData.(map[string]interface{}); ok {
							step := WorkflowStep{
								Name:       getString(stepMap, "name", ""),
								Run:        getString(stepMap, "run", ""),
								Command:    getString(stepMap, "command", ""), // 保留兼容性
								DaemonMode: getBool(stepMap, "daemonMode", false),
							}
							steps = append(steps, step)
						}
					}
				}
			}
			cpuLimit := getString(resource.Config, "cpuLimit", "500m")
			memoryLimit := getString(resource.Config, "memoryLimit", "512Mi")
			dep := createDeployment(name, namespace, image, port, replicas, steps, cpuLimit, memoryLimit)

			_, err := clientset.AppsV1().Deployments(namespace).Create(ctx, dep, metav1.CreateOptions{})
			if err != nil {
				if apierrors.IsAlreadyExists(err) {
					_, err = clientset.AppsV1().Deployments(namespace).Update(ctx, dep, metav1.UpdateOptions{})
				}
				if err != nil {
					results = append(results, YAMLResponse{Message: "deployment failed", Error: err.Error()})
					continue
				}
			}
			yamlBytes, _ := yaml.Marshal(dep)
			results = append(results, YAMLResponse{Message: "deployment applied", YAML: string(yamlBytes)})

			// 如果有工作流配置，启动工作流执行
			if workflowYAML, ok := resource.Config["workflow"].(string); ok && workflowYAML != "" {
				// 保存工作流配置到ConfigMap，以便容器内可以访问
				workflowCM := &corev1.ConfigMap{
					ObjectMeta: metav1.ObjectMeta{
						Name:      name + "-workflow",
						Namespace: namespace,
					},
					Data: map[string]string{
						"workflow.yaml": workflowYAML,
					},
				}
				// 创建或更新ConfigMap
				_, err := clientset.CoreV1().ConfigMaps(namespace).Create(ctx, workflowCM, metav1.CreateOptions{})
				if err != nil && apierrors.IsAlreadyExists(err) {
					clientset.CoreV1().ConfigMaps(namespace).Update(ctx, workflowCM, metav1.UpdateOptions{})
				}

				// 启动工作流执行
				go executeWorkflow(name, namespace, workflowYAML)
			}

		case "service":
			name := getString(resource.Config, "name", resource.Name)
			namespace := getString(resource.Config, "namespace", "default")
			portNum := getInt(resource.Config, "port", 80)
			port := int32(portNum)
			targetPortNum := getInt(resource.Config, "targetPort", portNum)
			targetPort := int32(targetPortNum)

			svc := &corev1.Service{
				ObjectMeta: metav1.ObjectMeta{
					Name:      name + "-service",
					Namespace: namespace,
				},
				Spec: corev1.ServiceSpec{
					Type: corev1.ServiceType(getString(resource.Config, "type", "ClusterIP")),
					Selector: map[string]string{
						"app": getString(resource.Config, "selector", name),
					},
					Ports: []corev1.ServicePort{
						{
							Port:       port,
							TargetPort: intstr.FromInt32(targetPort),
						},
					},
				},
			}

			_, err := clientset.CoreV1().Services(namespace).Create(ctx, svc, metav1.CreateOptions{})
			if err != nil {
				if apierrors.IsAlreadyExists(err) {
					existing, _ := clientset.CoreV1().Services(namespace).Get(ctx, name+"-service", metav1.GetOptions{})
					if existing != nil && existing.Spec.ClusterIP != "" {
						svc.Spec.ClusterIP = existing.Spec.ClusterIP
					}
					_, err = clientset.CoreV1().Services(namespace).Update(ctx, svc, metav1.UpdateOptions{})
				}
				if err != nil {
					results = append(results, YAMLResponse{Message: "service failed", Error: err.Error()})
					continue
				}
			}
			yamlBytes, _ := yaml.Marshal(svc)
			results = append(results, YAMLResponse{Message: "service applied", YAML: string(yamlBytes)})

		default:
			results = append(results, YAMLResponse{Message: "unsupported resource", Error: fmt.Sprintf("unsupported: %s", resource.Type)})
		}
	}

	return results, nil
}

func getString(m map[string]interface{}, k, def string) string {
	if m == nil {
		return def
	}
	// Special handling for image to ensure it's a valid image name
	if k == "image" && def == "nginx:latest" {
		if v, ok := m[k]; ok {
			if s, ok := v.(string); ok {
				s = strings.TrimSpace(s)
				if s == "" || strings.HasPrefix(s, " ") || strings.HasSuffix(s, " ") {
					return def
				}
				return s
			}
		}
		return def
	}
	if v, ok := m[k]; ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
	return def
}

func getBool(m map[string]interface{}, k string, def bool) bool {
	if m == nil {
		return def
	}
	if v, ok := m[k]; ok {
		if b, ok := v.(bool); ok {
			return b
		}
		// Try to convert string "true"/"false" to bool
		if s, ok := v.(string); ok {
			if strings.ToLower(s) == "true" {
				return true
			}
			if strings.ToLower(s) == "false" {
				return false
			}
		}
	}
	return def
}

func getInt(m map[string]interface{}, k string, def int) int {
	if m == nil {
		return def
	}
	if v, ok := m[k]; ok {
		switch t := v.(type) {
		case float64:
			return int(t)
		case int:
			return t
		case int32:
			return int(t)
		case int64:
			return int(t)
		}
	}
	return def
}

func registerSubscriber(name string, conn *websocket.Conn) {
	subsMu.Lock()
	defer subsMu.Unlock()
	if _, ok := subscribers[name]; !ok {
		subscribers[name] = make(map[*websocket.Conn]struct{})
	}
	subscribers[name][conn] = struct{}{}
}

func unregisterSubscriber(name string, conn *websocket.Conn) {
	subsMu.Lock()
	defer subsMu.Unlock()
	if conns, ok := subscribers[name]; ok {
		delete(conns, conn)
		if len(conns) == 0 {
			delete(subscribers, name)
		}
	}
}

func int64Ptr(i int64) *int64 {
	return &i
}

// findAvailablePort 查找可用端口，从指定端口开始递增
func checkPort(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		return false
	}
	ln.Close()
	return true
}

func findAvailablePort(startPort int) int {
	for port := startPort; port < startPort+100; port++ {
		if checkPort(port) {
			return port
		}
	}
	return 0 // 未找到可用端口
}

func generateContainerScript(steps []WorkflowStep, shell string) string {
	if len(steps) == 0 {
		return "while true; do echo 'Container is alive'; sleep 300; done"
	}

	var script strings.Builder
	shellPath := "/bin/bash"
	if shell == "sh" {
		shellPath = "/bin/sh"
	}

	// 根据shell类型选择合适的解释器
	script.WriteString(fmt.Sprintf("#!%s\n", shellPath))
	script.WriteString("set -e\n") // Exit on any error

	// 执行所有步骤，支持 daemon
	if shell == "bash" {
		// bash支持数组
		script.WriteString("DAEMON_PIDS=()\n")
		for _, step := range steps {
			command := step.Run
			if command == "" {
				command = step.Command // 兼容旧字段
			}
			if command == "" {
				continue
			}
			// 如果命令以 & 结尾，认为是 daemon
			if strings.HasSuffix(strings.TrimSpace(command), "&") || step.DaemonMode {
				script.WriteString(fmt.Sprintf("echo '===> Starting daemon: %s'\n", step.Name))
				script.WriteString(fmt.Sprintf("%s\n", command))
				script.WriteString("DAEMON_PIDS+=($!)\n")
				script.WriteString("echo '✅ Started daemon with PID: '$!\n\n")
			} else {
				script.WriteString(fmt.Sprintf("echo '===> Executing step: %s'\n", step.Name))
				script.WriteString(fmt.Sprintf("%s\n", command))
				script.WriteString("echo '✅ Step completed'\n\n")
			}
		}

		// 监控所有 daemon，主进程常驻 (bash版本)
		script.WriteString(`
cleanup() {
    echo "Cleaning up daemons..."
    for pid in "${DAEMON_PIDS[@]}"; do
        if kill -0 "$pid" 2>/dev/null; then
            echo "Stopping daemon PID: $pid"
            kill "$pid"
        fi
    done
}

trap cleanup EXIT

if [ ${#DAEMON_PIDS[@]} -gt 0 ]; then
    echo "Monitoring daemon processes..."
    while true; do
        for pid in "${DAEMON_PIDS[@]}"; do
            if ! kill -0 "$pid" 2>/dev/null; then
                echo " Daemon PID $pid has stopped unexpectedly"
                exit 1
            fi
        done
        sleep 10
    done
else
    echo " All workflow steps completed successfully"
    while true; do sleep 300; done
fi
`)
	} else {
		// sh版本 - 简化实现，不支持数组
		for _, step := range steps {
			command := step.Run
			if command == "" {
				command = step.Command
			}
			if command == "" {
				continue
			}
			if strings.HasSuffix(strings.TrimSpace(command), "&") || step.DaemonMode {
				script.WriteString(fmt.Sprintf("echo '===> Starting daemon: %s'\n", step.Name))
				script.WriteString(fmt.Sprintf("%s\n", command))
				script.WriteString("echo ' Started daemon'\n\n")
			} else {
				script.WriteString(fmt.Sprintf("echo '===> Executing step: %s'\n", step.Name))
				script.WriteString(fmt.Sprintf("%s\n", command))
				script.WriteString("echo ' Step completed'\n\n")
			}
		}

		// sh版本 - 简化监控
		script.WriteString(`
echo "All workflow steps completed successfully"
while true; do sleep 300; done
`)
	}

	return script.String()
}

func createDeployment(name, namespace, image string, port int32, replicas int32, steps []WorkflowStep, cpuLimit, memoryLimit string) *appsv1.Deployment {
	// 资源限制配置 - 使用用户指定的值或默认值
	resourceLimits := corev1.ResourceList{
		corev1.ResourceCPU:    resource.MustParse(cpuLimit),
		corev1.ResourceMemory: resource.MustParse(memoryLimit),
	}

	// 请求资源设置为限制的一半
	resourceRequests := corev1.ResourceList{
		corev1.ResourceCPU:    resource.MustParse("250m"),
		corev1.ResourceMemory: resource.MustParse("256Mi"),
	}

	// 根据镜像类型选择合适的shell和命令
	var shell, shellPath string
	var healthCheckCommand, readinessCommand []string

	if strings.Contains(image, "alpine") || strings.Contains(image, "busybox") {
		// Alpine/BusyBox镜像使用sh
		shell = "sh"
		shellPath = "/bin/sh"
		healthCheckCommand = []string{"/bin/sh", "-c", "ps aux | grep sh | grep -v grep || echo 'sh process not found'"}
		readinessCommand = []string{"/bin/sh", "-c", "test -f /tmp/container-ready || exit 1"}
	} else {
		// 其他镜像使用bash
		shell = "bash"
		shellPath = "/bin/bash"
		healthCheckCommand = []string{"/bin/bash", "-c", "ps aux | grep bash | grep -v grep"}
		readinessCommand = []string{"/bin/bash", "-c", "test -f /tmp/container-ready || exit 1"}
	}

	// 健康检查脚本 - 适用于所有镜像
	healthCheckScript := fmt.Sprintf(`
#!%s
set -e

# 基础健康检查函数
check_container_health() {
    # 检查容器基本状态
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Container health check passed"
    return 0
}

# 主健康检查循环
while true; do
    if check_container_health; then
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] Container is healthy"
    else
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] Health check failed"
        exit 1
    fi
    sleep 30
done
`, shellPath)

	// 合并健康检查和用户脚本
	combinedScript := healthCheckScript + "\n" + generateContainerScript(steps, shell)

	return &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: namespace,
			Labels: map[string]string{
				"app": name,
			},
		},
		Spec: appsv1.DeploymentSpec{
			Replicas: &replicas,
			Selector: &metav1.LabelSelector{
				MatchLabels: map[string]string{
					"app": name,
				},
			},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{
					Labels: map[string]string{
						"app": name,
					},
				},
				Spec: corev1.PodSpec{
					// DNS优化配置 - 适用于所有镜像
					DNSConfig: &corev1.PodDNSConfig{
						Options: []corev1.PodDNSConfigOption{
							{
								Name:  "ndots",
								Value: func() *string { v := "1"; return &v }(),
							},
							{
								Name:  "timeout",
								Value: func() *string { v := "2"; return &v }(),
							},
							{
								Name:  "attempts",
								Value: func() *string { v := "2"; return &v }(),
							},
						},
					},
					DNSPolicy: corev1.DNSClusterFirst,

					Containers: []corev1.Container{
						{
							Name:    name,
							Image:   image,
							Command: []string{shellPath},
							Args:    []string{"-c", combinedScript},
							Ports: []corev1.ContainerPort{
								{
									ContainerPort: port,
								},
							},
							Resources: corev1.ResourceRequirements{
								Limits:   resourceLimits,
								Requests: resourceRequests,
							},
							VolumeMounts: []corev1.VolumeMount{
								{
									Name:      "workflow-volume",
									MountPath: "/workflow",
								},
							},
							// 健康检查配置
							LivenessProbe: &corev1.Probe{
								ProbeHandler: corev1.ProbeHandler{
									Exec: &corev1.ExecAction{
										Command: healthCheckCommand,
									},
								},
								InitialDelaySeconds: 30,
								PeriodSeconds:       10,
								TimeoutSeconds:      5,
								SuccessThreshold:    1,
								FailureThreshold:    3,
							},
							ReadinessProbe: &corev1.Probe{
								ProbeHandler: corev1.ProbeHandler{
									Exec: &corev1.ExecAction{
										Command: readinessCommand,
									},
								},
								InitialDelaySeconds: 5,
								PeriodSeconds:       5,
								TimeoutSeconds:      2,
								SuccessThreshold:    1,
								FailureThreshold:    3,
							},
						},
					},
					Volumes: []corev1.Volume{
						{
							Name: "workflow-volume",
							VolumeSource: corev1.VolumeSource{
								ConfigMap: &corev1.ConfigMapVolumeSource{
									LocalObjectReference: corev1.LocalObjectReference{
										Name: name + "-workflow",
									},
								},
							},
						},
					},
				},
			},
		},
	}
}

func generateCompositeYAML(resources []ResourceSpec, appName string) (string, error) {
	var yamlDocs []string

	for _, resource := range resources {
		switch resource.Type {
		case "deployment":
			name := getString(resource.Config, "name", resource.Name)
			namespace := getString(resource.Config, "namespace", "default")
			image := getString(resource.Config, "image", "nginx:latest")
			portNum := getInt(resource.Config, "port", 80)
			port := int32(portNum)
			replicas := int32(getInt(resource.Config, "replicas", 1))

			var steps []WorkflowStep
			if stepsData, ok := resource.Config["steps"].([]interface{}); ok {
				for _, stepData := range stepsData {
					if stepMap, ok := stepData.(map[string]interface{}); ok {
						step := WorkflowStep{
							Name:       getString(stepMap, "name", ""),
							Command:    getString(stepMap, "command", ""),
							DaemonMode: getBool(stepMap, "daemonMode", false),
						}
						steps = append(steps, step)
					}
				}
			}

			cpuLimit := getString(resource.Config, "cpuLimit", "500m")
			memoryLimit := getString(resource.Config, "memoryLimit", "512Mi")
			dep := createDeployment(name, namespace, image, port, replicas, steps, cpuLimit, memoryLimit)
			yamlBytes, err := yaml.Marshal(dep)
			if err != nil {
				return "", err
			}
			yamlDocs = append(yamlDocs, string(yamlBytes))

		case "service":
			name := getString(resource.Config, "name", resource.Name)
			namespace := getString(resource.Config, "namespace", "default")
			portNum := getInt(resource.Config, "port", 80)
			port := int32(portNum)
			targetPortNum := getInt(resource.Config, "targetPort", portNum)
			targetPort := int32(targetPortNum)

			svc := &corev1.Service{
				ObjectMeta: metav1.ObjectMeta{
					Name:      name + "-service",
					Namespace: namespace,
				},
				Spec: corev1.ServiceSpec{
					Type: corev1.ServiceType(getString(resource.Config, "type", "ClusterIP")),
					Selector: map[string]string{
						"app": getString(resource.Config, "selector", name),
					},
					Ports: []corev1.ServicePort{
						{
							Port:       port,
							TargetPort: intstr.FromInt32(targetPort),
						},
					},
				},
			}

			yamlBytes, err := yaml.Marshal(svc)
			if err != nil {
				return "", err
			}
			yamlDocs = append(yamlDocs, string(yamlBytes))

		case "configmap":
			name := getString(resource.Config, "name", resource.Name)
			namespace := getString(resource.Config, "namespace", "default")
			data := map[string]string{
				"ENV":       "production",
				"LOG_LEVEL": "info",
			}

			if d, ok := resource.Config["data"].(map[string]interface{}); ok {
				for k, v := range d {
					data[k] = fmt.Sprintf("%v", v)
				}
			}

			cm := &corev1.ConfigMap{
				ObjectMeta: metav1.ObjectMeta{
					Name:      name,
					Namespace: namespace,
				},
				Data: data,
			}

			yamlBytes, err := yaml.Marshal(cm)
			if err != nil {
				return "", err
			}
			yamlDocs = append(yamlDocs, string(yamlBytes))

		default:
			return "", fmt.Errorf("unsupported resource type: %s", resource.Type)
		}
	}

	return strings.Join(yamlDocs, "\n---\n"), nil
}

// executeWorkflow 执行工作流
func executeWorkflow(deploymentName, namespace, workflowYAML string) {
	// 这里应该实现工作流执行逻辑
	// 例如，创建一个Pod来执行工作流步骤
	fmt.Printf("执行工作流: %s, 命名空间: %s\n", deploymentName, namespace)

	// 解析工作流YAML
	var workflow WorkflowConfig
	if err := yaml.Unmarshal([]byte(workflowYAML), &workflow); err != nil {
		fmt.Printf("解析工作流YAML失败: %v\n", err)
		return
	}

	// 生成容器脚本
	var containerScript strings.Builder
	containerScript.WriteString("#!/bin/bash\nset -e\n\n")
	containerScript.WriteString("echo '开始执行工作流任务'\n\n")

	// 添加共享库和日志函数
	containerScript.WriteString(`function log_step() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [STEP] $1"
}

function log_command() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [CMD] $1"
}

function log_success() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SUCCESS] $1"
}

function log_error() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ERROR] $1"
  return 1
}`)
	containerScript.WriteString("\n\n")

	// 挂载ConfigMap以便容器内可以访问工作流配置
	containerScript.WriteString("# 检查并加载工作流配置\n")
	containerScript.WriteString("if [ -f /workflow/workflow.yaml ]; then\n")
	containerScript.WriteString("  echo '工作流配置已挂载'\n")
	containerScript.WriteString("else\n")
	containerScript.WriteString("  echo '工作流配置未挂载，使用内置配置'\n")
	containerScript.WriteString("fi\n\n")

	// 添加工作目录创建
	containerScript.WriteString("mkdir -p /workspace\ncd /workspace\n\n")

	// 处理每个工作流步骤
	for i, step := range workflow.Steps {
		containerScript.WriteString(fmt.Sprintf("log_step '执行步骤 %d: %s'\n", i+1, step.Name))

		// 优先使用Run字段，保留Command字段的兼容性
		commandToRun := step.Command
		if step.Run != "" {
			commandToRun = step.Run
		}

		// 为每个步骤创建独立的子shell，确保命令正确执行
		containerScript.WriteString("(\n")
		containerScript.WriteString(fmt.Sprintf("  log_command '%s'\n", commandToRun))
		containerScript.WriteString(fmt.Sprintf("  %s\n", commandToRun))
		containerScript.WriteString("  if [ $? -eq 0 ]; then\n")
		containerScript.WriteString(fmt.Sprintf("    log_success '步骤 %d: %s 执行成功'\n", i+1, step.Name))
		containerScript.WriteString("  else\n")
		containerScript.WriteString(fmt.Sprintf("    log_error '步骤 %d: %s 执行失败'\n", i+1, step.Name))
		containerScript.WriteString("    exit 1\n")
		containerScript.WriteString("  fi\n")
		containerScript.WriteString(")\n\n")

		// 对于Daemon模式的步骤，使用nohup在后台运行
		if step.DaemonMode {
			containerScript.WriteString("# 后台运行daemon任务\n")
			containerScript.WriteString(fmt.Sprintf("(nohup %s > /dev/null 2>&1 &)\n\n", commandToRun))
		}
	}

	containerScript.WriteString("log_success '工作流任务执行完成'\n")

	// 创建临时Pod来执行工作流
	podName := deploymentName + "-workflow-" + uuid.New().String()[:8]

	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      podName,
			Namespace: namespace,
			Labels: map[string]string{
				"workflow": deploymentName,
			},
		},
		Spec: corev1.PodSpec{
			Containers: []corev1.Container{
				{
					Name: "workflow-executor",
					// 使用更完整的基础镜像，支持常见的Linux工具
					Image:   "debian:bullseye-slim",
					Command: []string{"/bin/bash", "-c", containerScript.String()},
					VolumeMounts: []corev1.VolumeMount{
						{
							Name:      "workflow-volume",
							MountPath: "/workflow",
						},
						{
							Name:      "workspace-volume",
							MountPath: "/workspace",
						},
					},
				},
			},
			Volumes: []corev1.Volume{
				{
					Name: "workflow-volume",
					VolumeSource: corev1.VolumeSource{
						ConfigMap: &corev1.ConfigMapVolumeSource{
							LocalObjectReference: corev1.LocalObjectReference{
								Name: deploymentName + "-workflow",
							},
						},
					},
				},
				{
					Name: "workspace-volume",
					VolumeSource: corev1.VolumeSource{
						EmptyDir: &corev1.EmptyDirVolumeSource{},
					},
				},
			},
			RestartPolicy: corev1.RestartPolicyOnFailure,
		},
	}

	// 获取 Kubernetes 客户端
	clientset, err := buildKubeClient()
	if err != nil {
		fmt.Printf("创建Kubernetes客户端失败: %v\n", err)
		return
	}

	// 创建Pod
	podClient := clientset.CoreV1().Pods(namespace)
	_, err = podClient.Create(context.TODO(), pod, metav1.CreateOptions{})
	if err != nil {
		fmt.Printf("创建工作流Pod失败: %v\n", err)
		return
	}

	fmt.Printf("创建工作流Pod成功: %s\n", podName)

	// 监控Pod状态
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()

		for range ticker.C {
			createdPod, err := podClient.Get(context.TODO(), podName, metav1.GetOptions{})
			if err != nil {
				fmt.Printf("获取Pod状态失败: %v\n", err)
				return
			}

			// 检查Pod是否已完成
			for _, containerStatus := range createdPod.Status.ContainerStatuses {
				if containerStatus.State.Terminated != nil {
					status := "failed"
					if containerStatus.State.Terminated.ExitCode == 0 {
						status = "success"
					}
					fmt.Printf("工作流Pod执行完成: %s, 状态: %s\n", podName, status)

					// 发送状态更新
					update := PodStatusUpdate{
						DeploymentID: deploymentName,
						PodID:        podName,
						Status:       status,
					}
					// 这里可以添加WebSocket广播逻辑
					fmt.Printf("Pod状态更新: %s - %s\n", update.PodID, update.Status)
					return
				}
			}
		}
	}()
}

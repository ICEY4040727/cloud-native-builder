// Docker Desktop专用配置
package main

import (
	"fmt"
	"os"
	"path/filepath"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

func main() {
	fmt.Println("启动Kubernetes客户端创建流程")
	
	// Docker Desktop Kubernetes配置
	dockerKubePath := filepath.Join(os.Getenv("USERPROFILE"), ".docker", "desktop", "kubernetes", "kubeconfig")
	fmt.Printf("强制使用Docker Desktop kubeconfig: %s\n", dockerKubePath)
	
	// 检查kubeconfig文件是否存在
	if _, err := os.Stat(dockerKubePath); os.IsNotExist(err) {
		fmt.Printf("错误: Docker Desktop kubeconfig文件不存在: %s\n", dockerKubePath)
		fmt.Println("请确保Docker Desktop已安装并且Kubernetes功能已启用")
		return
	}
	
	// 构建配置
	cfg, err := clientcmd.BuildConfigFromFlags("", dockerKubePath)
	if err != nil {
		fmt.Printf("构建配置失败: %v\n", err)
		return
	}
	
	// 设置Docker Desktop特定配置
	cfg.Host = "https://kubernetes.docker.internal:6443"
	
	// 注意：在生产环境中应该避免使用Insecure: true
	// 这里仅用于开发测试环境
	cfg.TLSClientConfig = rest.TLSClientConfig{Insecure: true}
	
	// 创建Kubernetes客户端
	clientset, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		fmt.Printf("创建Kubernetes客户端失败: %v\n", err)
		return
	}
	
	fmt.Println("成功创建Docker Desktop Kubernetes客户端")
	
	// 测试连接 - 获取集群信息
	serverVersion, err := clientset.Discovery().ServerVersion()
	if err != nil {
		fmt.Printf("获取集群版本失败: %v\n", err)
	} else {
		fmt.Printf("连接成功，Kubernetes版本: %s\n", serverVersion.String())
	}
}
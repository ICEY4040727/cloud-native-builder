import React, { useState, useCallback } from "react";
import {
  ReactFlow,
  useNodesState,
  useEdgesState,
  addEdge,
  Background,
  Controls,
  MiniMap,
  Connection,
  Edge,
  Node,
  Handle,
  Position,
} from "@xyflow/react";
import {
  Button,
  Card,
  Modal,
  Form,
  Input,
  Select,
  InputNumber,
  Tag,
  Alert,
  Steps,
  Tooltip,
  message,
} from "antd";
import "antd/dist/reset.css";
import "@xyflow/react/dist/style.css";
import "./App.css";
import { API_PATHS } from "./config";
import { RESOURCE_SCHEMAS } from "./types/resourceSchemas";

const initialNodes: Node[] = [];
const initialEdges: Edge[] = [];

interface FlowNodeData {
  type: string;
  name: string;
  [key: string]: any;
}

type FlowNode = Node<FlowNodeData>;

const renderNodeContent = (data: FlowNodeData): React.ReactNode => {
  const entries = Object.entries(data);
  const validEntries = entries.filter(
    ([key, value]) => key !== "type" && key !== "name" && value
  );

  return (
    <>
      {validEntries.map(([key, value]) => (
        <p key={key} style={{ margin: "2px 0", fontSize: "12px" }}>
          <strong>{key}:</strong> {String(value)}
        </p>
      ))}
    </>
  );
};

const GenericNode = ({ data }: { data: FlowNodeData }) => (
  <Card
    title={`${data.type}: ${data.name}`}
    size="small"
    style={{
      width: 220,
      border: "2px solid #722ed1",
      backgroundColor: "#f9f0ff",
      position: "relative",
    }}
  >
    <Handle
      type="target"
      position={Position.Left}
      style={{ background: "#555" }}
    />

    {renderNodeContent(data)}

    <Handle
      type="source"
      position={Position.Right}
      style={{ background: "#555" }}
    />
  </Card>
);

const nodeTypes = {
  deployment: ({ data }: { data: FlowNodeData }) => (
    <Card
      title={`Deployment: ${data.name}`}
      size="small"
      style={{
        width: 200,
        border: "2px solid #1890ff",
        backgroundColor: "#f0f8ff",
        position: "relative",
      }}
    >
      <Handle
        type="target"
        position={Position.Left}
        style={{ background: "#555" }}
      />

      <p>
        <strong>Image:</strong> {data.image}
      </p>
      <p>
        <strong>Replicas:</strong> {data.replicas}
      </p>
      <p>
        <strong>Port:</strong> {data.port}
      </p>

      <Handle
        type="source"
        position={Position.Right}
        style={{ background: "#555" }}
      />
    </Card>
  ),
  service: ({ data }: { data: FlowNodeData }) => (
    <Card
      title={`Service: ${data.name}`}
      size="small"
      style={{
        width: 180,
        border: "2px solid #52c41a",
        backgroundColor: "#f6ffed",
        position: "relative",
      }}
    >
      <Handle
        type="target"
        position={Position.Left}
        style={{ background: "#555" }}
      />

      <p>
        <strong>Type:</strong> {data.type}
      </p>
      <p>
        <strong>Port:</strong> {data.port}
      </p>
      <p>
        <strong>Target:</strong> {data.targetPort}
      </p>

      <Handle
        type="source"
        position={Position.Right}
        style={{ background: "#555" }}
      />
    </Card>
  ),
  pod: ({ data }: { data: FlowNodeData }) => {
    const tooltipContent = (
      <div>
        <p>
          <strong>Pod名称:</strong> {data.name}
        </p>
        <p>
          <strong>状态:</strong> {data.status || "Pending"}
        </p>
        <p>
          <strong>CPU使用:</strong> {data.cpuUsage || "0m"}
        </p>
        <p>
          <strong>内存使用:</strong> {data.memoryUsage || "0Mi"}
        </p>
        <p>
          <strong>重启次数:</strong> {data.restartCount || "0"}
        </p>
        <p>
          <strong>运行时间:</strong> {data.uptime || "0s"}
        </p>
        <p>
          <strong>节点:</strong> {data.nodeName || "unknown"}
        </p>
        <p>
          <strong>Daemon状态:</strong>{" "}
          {data.daemonStatus ? "运行中" : "异常/未运行"}
        </p>
      </div>
    );

    // 根据 daemonStatus 决定颜色
    const isDaemonAlive = !!data.daemonStatus;
    const podColor = isDaemonAlive ? "#52c41a" : "#ff4d4f"; // 绿色/红色
    const podBg = isDaemonAlive ? "#f6ffed" : "#fff1f0";

    return (
      <Tooltip title={tooltipContent} placement="right">
        <Card
          title={`Pod: ${data.name}`}
          size="small"
          style={{
            width: 160,
            border: `2px solid ${podColor}`,
            backgroundColor: podBg,
            position: "relative",
            cursor: "pointer",
          }}
        >
          <Handle
            type="target"
            position={Position.Left}
            style={{ background: "#555" }}
          />

          <p>
            <strong>Status:</strong> {data.status || "Pending"}
          </p>
          <p>
            <strong>CPU:</strong> {data.cpuUsage || "0m"}
          </p>
          <p>
            <strong>Memory:</strong> {data.memoryUsage || "0Mi"}
          </p>
          <p>
            <strong>Daemon:</strong> {isDaemonAlive ? "运行中" : "异常/未运行"}
          </p>

          <Handle
            type="source"
            position={Position.Right}
            style={{ background: "#555" }}
          />
        </Card>
      </Tooltip>
    );
  },
  configmap: GenericNode,
};

const FlowEditor: React.FC = () => {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const [isModalVisible, setIsModalVisible] = useState(false);
  const [currentNodeType, setCurrentNodeType] = useState("deployment");
  const [yamlResult, setYamlResult] = useState<string>("");
  const [isYamlModalVisible, setIsYamlModalVisible] = useState(false);
  const [deploymentStatus, setDeploymentStatus] = useState<string>("pending");
  const [form] = Form.useForm();
  // WebSocket连接状态变量
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [wsConnection, setWsConnection] = useState<WebSocket | null>(null);
  const [wsStatus, setWsStatus] = useState<
    "connecting" | "connected" | "disconnected" | "error"
  >("disconnected");

  // 修复：Hooks只能在组件顶层声明
  const wsRef = React.useRef<WebSocket | null>(null);
  const retryCountRef = React.useRef(0);
  const retryTimeoutRef = React.useRef<
    ReturnType<typeof setTimeout> | undefined
  >(undefined);

  // WebSocket connection initialization
  React.useEffect(() => {
    // 检查后端健康状态
    const checkBackendHealth = async () => {
      try {
        const response = await fetch(API_PATHS.HEALTH_CHECK);
        if (!response.ok) {
          message.warning("后端服务可能未启动，请确保服务已运行");
        }
      } catch (error) {
        message.warning("无法连接到后端服务，请确保服务已运行");
      }
    };

    checkBackendHealth();

    const maxRetries = 3;
    const retryInterval = 5000; // 增加到5秒
    let heartbeatInterval: ReturnType<typeof setInterval> | undefined;
    let isCleaningUp = false;

    const cleanup = () => {
      if (isCleaningUp) return; // 防止重复清理
      isCleaningUp = true;
      
      // Clean up the existing WebSocket connection if it exists
      if (wsRef.current) {
        // Remove all event listeners to prevent memory leaks
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;

        // Close the connection
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.close();
        }
        wsRef.current = null;
      }

      // Clear any pending retry timeouts
      if (retryTimeoutRef.current) {
        clearTimeout(retryTimeoutRef.current);
        retryTimeoutRef.current = undefined;
      }

      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = undefined;
      }

      // Reset the connection state
      setWsConnection(null);
      setWsStatus("disconnected");
      isCleaningUp = false;
    };

    const connectWebSocket = () => {
      try {
        if (retryCountRef.current >= maxRetries) {
          console.error(
            "WebSocket reconnection failed, maximum retries reached"
          );
          return;
        }

        cleanup();

        console.log(
          `Attempting WebSocket connection (${
            retryCountRef.current + 1
          }/${maxRetries})...`
        );
        const ws = new WebSocket(API_PATHS.WS_URL);
        wsRef.current = ws;

        ws.onopen = () => {
          console.log("WebSocket connection established");
          retryCountRef.current = 0;
          setWsConnection(ws);
          setWsStatus("connected");
          
          // 静默连接，不显示连接成功消息
          // message.success("Connected to server");

          // 不自动订阅任何deployment，只在用户手动添加deployment节点时订阅
          console.log("WebSocket连接已建立，等待用户手动添加deployment节点进行订阅");

          // 启动心跳定时器
          heartbeatInterval = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ping" }));
            }
          }, 30000); // 每30秒
        };

        ws.onmessage = (event) => {
          try {
            // 打印原始 event.data 便于调试
            console.log("WebSocket raw data:", event.data);
            const data = JSON.parse(event.data);
            console.log("Received WebSocket message:", data);

            if (data.error) {
              message.error(`Server error: ${data.error}`);
              return;
            }

            // 处理心跳响应
            if (data.type === "pong") {
              console.log("Received pong heartbeat");
              return;
            }

            // 处理连接确认消息
            if (data.status === "connected" && data.resource) {
              console.log("WebSocket connected to:", data.resource);
              return;
            }

            // 只处理 pod 类型
            if (data.type === "pod" && data.podId) {
              setNodes((currentNodes) => {
                // 查找是否已有该 pod 节点
                const idx = currentNodes.findIndex(
                  (node) => node.type === "pod" && node.id === data.podId
                );
                if (idx === -1) {
                  // 自动补全 pod 节点
                  const newPod: FlowNode = {
                    id: data.podId,
                    type: "pod",
                    position: { x: Math.random() * 300, y: Math.random() * 300 },
                    data: {
                      type: "Pod",
                      name: data.podId,
                      status: data.status,
                      cpuUsage: data.cpuUsage || "0m",
                      memoryUsage: data.memoryUsage || "0Mi",
                      daemonStatus: data.daemonStatus,
                    },
                  };
                  return [...currentNodes, newPod];
                } else {
                  // 更新已有 pod 节点
                  return currentNodes.map((node, i) => {
                    if (i === idx) {
                      return {
                        ...node,
                        data: {
                          ...node.data,
                          status: data.status,
                          cpuUsage: data.cpuUsage || "0m",
                          memoryUsage: data.memoryUsage || "0Mi",
                          daemonStatus: data.daemonStatus,
                        },
                      };
                    }
                    return node;
                  });
                }
              });
            } else if (data.type && data.type !== "pod") {
              // 其他类型的消息，不当作错误处理
              console.log(`Received ${data.type} type message, not a pod update`);
            } else {
              // 无type字段或格式不正确的消息
              console.warn("Received message without proper type field:", data);
            }
          } catch (error) {
            console.error("Failed to parse WebSocket message:", error);
            message.warning("Received invalid data from server");
          }
        };

        ws.onclose = () => {
          console.log("WebSocket connection closed");
          setWsConnection(null);
          wsRef.current = null;
          setWsStatus("disconnected");

          if (heartbeatInterval) {
            clearInterval(heartbeatInterval);
            heartbeatInterval = undefined;
          }

          retryCountRef.current++;
          if (retryCountRef.current < maxRetries) {
            console.log(
              `Preparing to reconnect (${retryCountRef.current}/${maxRetries})...`
            );
            // 静默重连，不显示消息
            // message.info(
            //   `Connection lost. Retrying... (${retryCountRef.current}/${maxRetries})`
            // );
            retryTimeoutRef.current = setTimeout(
              connectWebSocket,
              retryInterval
            );
          } else {
            console.error(
              "WebSocket reconnection failed, maximum retries reached"
            );
            setWsStatus("error");
            // 静默错误，不显示消息
            // message.error(
            //   "Failed to connect to server after multiple attempts"
            // );
          }
        };

        ws.onerror = (error) => {
          console.error("WebSocket error:", error);
          setWsStatus("error");
          // 静默错误，不显示消息
          // message.error("Connection error occurred");
          if (heartbeatInterval) {
            clearInterval(heartbeatInterval);
            heartbeatInterval = undefined;
          }
        };
      } catch (error) {
        console.error("Failed to connect to WebSocket:", error);
        retryCountRef.current++;
        if (retryCountRef.current < maxRetries) {
          retryTimeoutRef.current = setTimeout(connectWebSocket, retryInterval);
        }
      }
    };

    connectWebSocket();

    // Cleanup function
    return () => {
      cleanup();
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = undefined;
      }
    };
  }, [setNodes, nodes]); // 添加setNodes和nodes依赖


  const onConnect = useCallback(
    (params: Connection) => {
      console.log("连接建立:", params);
      setEdges((eds) => addEdge(params, eds));
    },
    [setEdges]
  );

  const addNode = useCallback(() => {
    setIsModalVisible(true);
  }, []);

  const handleResourceTypeChange = (value: string) => {
    setCurrentNodeType(value);
    form.resetFields();
    form.setFieldsValue({ type: value });
  };

  const handleAddNode = (values: any) => {
    // 重要：区分资源类型和服务类型
    // currentNodeType 是用户选择的资源类型（如 "service"）
    // values.type 是服务类型选择器的值（如 "LoadBalancer"），只在service资源中存在
    const resourceType = currentNodeType; // 从状态中获取实际的资源类型
    const { type: serviceType, ...config } = values; // 解构出服务类型（如果存在）和其他配置

    // 获取实际的资源类型（如 "service"）
    const actualResourceType = resourceType.toLowerCase();
    
    // 特殊处理workflow字段，确保它被正确添加到节点数据中
    // 构建节点数据对象
    const nodeData: any = {
      type: RESOURCE_SCHEMAS[actualResourceType]?.type || actualResourceType, // 使用固定的资源类型（如"Service"），而不是具体的服务类型值
      name: values.name,
    };
    
    // 将所有配置项添加到节点数据中
    Object.keys(config).forEach(key => {
      nodeData[key] = config[key];
    });
    
    // 如果是service资源，确保服务类型被正确保存
    if (actualResourceType === 'service' && serviceType) {
      nodeData.type = serviceType; // 服务类型（如LoadBalancer）保存在type字段
    }
    
    console.log('创建节点数据:', nodeData);

    // 确保节点的 type 属性是资源类别（如 "service"），而不是具体类型（如 "NodePort"）
    const newNode: FlowNode = {
      id: `${actualResourceType}-${Date.now()}`,
      type: actualResourceType, // 使用资源类型的小写形式（如 "service"），确保React Flow能正确识别
      position: { x: Math.random() * 300, y: Math.random() * 300 },
      data: nodeData,
    };

    setNodes((nds) => nds.concat(newNode));
    
    // 如果是deployment节点，建立WebSocket订阅
    if (actualResourceType === 'deployment' && wsConnection && wsConnection.readyState === WebSocket.OPEN) {
      const deploymentName = values.name;
      console.log(`新添加deployment节点，建立订阅: ${deploymentName}`);
      wsConnection.send(
        JSON.stringify({
          action: "subscribe",
          name: deploymentName,
          namespace: "default",
        })
      );
      message.success(`"${RESOURCE_SCHEMAS[actualResourceType]?.label}"节点添加成功，已建立监控订阅`);
    } else {
      message.success(`"${RESOURCE_SCHEMAS[actualResourceType]?.label}"节点添加成功`);
    }
    
    setIsModalVisible(false);
    form.resetFields();
  };

  const generateCompositeYAML = async () => {
    if (nodes.length === 0) {
      message.warning("请先在画布上添加节点");
      return;
    }

    // 只包含Deployment、Service、ConfigMap节点，排除Pod节点
    const resourceNodes = nodes.filter(
      (node) =>
        node.type === "deployment" ||
        node.type === "service" ||
        node.type === "configmap"
    );

    const compositeRequest = {
      applicationName: "frontend-app",
      resources: resourceNodes.map((node) => ({
        id: node.id,
        type: node.type,
        name: node.data.name,
        // 构建config对象，特别处理workflow字段
        config: (() => {
          const config: any = {};
          // 将所有字段复制到config中
          Object.keys(node.data).forEach(key => {
            // 跳过name字段，但保留其他字段包括type（服务类型）
            if (key !== 'name') {
              config[key] = node.data[key];
            }
          });
          // 确保workflow字段在顶层
          if (node.data.workflow) {
            config.workflow = node.data.workflow;
          }
          return config;
        })(),
      })),
      dependencies: edges
        .filter((edge) => {
          const sourceNode = nodes.find((n) => n.id === edge.source);
          const targetNode = nodes.find((n) => n.id === edge.target);
          // 只包含资源节点之间的依赖，排除Pod节点
          return (
            sourceNode &&
            targetNode &&
            sourceNode.type !== "pod" &&
            targetNode.type !== "pod"
          );
        })
        .map((edge) => ({
          from: edge.source,
          to: edge.target,
        })),
    };

    try {
      const response = await fetch(API_PATHS.GENERATE_YAML, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(compositeRequest),
      });

      const result = await response.json();

      if (response.ok) {
        setYamlResult(result.yaml);
        setIsYamlModalVisible(true);
        setDeploymentStatus("generated");

        // 不自动生成Pod节点，只在用户手动部署时生成
        // generatePodNodes();

        message.success("复合YAML生成成功！");
      } else {
        message.error(`生成失败: ${result.error}`);
      }
    } catch (error) {
      message.error("网络请求失败，请确保后端服务已启动");
    }
  };

  // 生成Pod节点的函数
  const generatePodNodes = () => {
    console.log("开始生成Pod节点，当前节点数:", nodes.length);

    // 找到所有Deployment节点，为每个生成Pod节点
    const deploymentNodes = nodes.filter((node) => node.type === "deployment");
    console.log("找到Deployment节点:", deploymentNodes.length);

    deploymentNodes.forEach((deploymentNode) => {
      const replicas = (deploymentNode.data.replicas as number) || 1;
      const deploymentName = deploymentNode.data.name;
      console.log(`Deployment ${deploymentName} 副本数:`, replicas);

      // 检查是否已存在该deployment的pod节点
      const existingPods = nodes.filter(n => 
              n.type === "pod" && 
              n.data?.name && 
              (n.data.name as string).startsWith(`${deploymentName}-pod-`)
            );
      
      // 如果已存在pod节点，跳过创建
      if (existingPods.length > 0) {
        console.log(`Deployment ${deploymentName} 的Pod节点已存在，跳过创建`);
        return;
      }

      // 为每个副本生成Pod节点
      for (let i = 0; i < replicas; i++) {
        const podNode: FlowNode = {
          id: `pod-${deploymentNode.id}-${i}-${Date.now()}`, // 添加时间戳确保唯一性
          type: "pod",
          position: {
            x: deploymentNode.position.x + 300 + i * 50,
            y: deploymentNode.position.y + i * 80,
          },
          data: {
            type: "Pod",
            name: `${deploymentNode.data.name}-pod-${i}`,
            status: "Pending",
            cpuUsage: "0m",
            memoryUsage: "0Mi",
            deploymentId: deploymentNode.id,
          },
        };

        setNodes((nds) => nds.concat(podNode));

        // 添加Deployment到Pod的连接
        const newEdge: Edge = {
          id: `edge-${deploymentNode.id}-${podNode.id}-${Date.now()}`,
          source: deploymentNode.id,
          target: podNode.id,
        };
        setEdges((eds) => eds.concat(newEdge));
      }
    });
  };

  const deployToCluster = async () => {
    setDeploymentStatus("deploying");
    message.info("开始部署应用...");

    // 只包含Deployment、Service、ConfigMap节点，排除Pod节点
    const resourceNodes = nodes.filter(
      (node) =>
        node.type === "deployment" ||
        node.type === "service" ||
        node.type === "configmap"
    );

    const compositeRequest = {
      applicationName: "frontend-app",
      resources: resourceNodes.map((node) => ({
        id: node.id,
        type: node.type,
        name: node.data.name,
        config: node.data,
      })),
      dependencies: edges
        .filter((edge) => {
          const sourceNode = nodes.find((n) => n.id === edge.source);
          const targetNode = nodes.find((n) => n.id === edge.target);
          return (
            sourceNode &&
            targetNode &&
            sourceNode.type !== "pod" &&
            targetNode.type !== "pod"
          );
        })
        .map((edge) => ({
          from: edge.source,
          to: edge.target,
        })),
    };

    try {
      const response = await fetch(API_PATHS.DEPLOY, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(compositeRequest),
      });

      const result = await response.json();

      if (response.ok) {
        setDeploymentStatus("running");
        message.success("应用部署成功！");
        
        // 部署成功后自动生成Pod节点
        generatePodNodes();
        message.info("已自动生成Pod节点");
      } else {
        message.error(`部署失败: ${result.error}`);
        setDeploymentStatus("generated");
      }
    } catch (error) {
      message.error("网络请求失败，请确保后端服务已启动");
      setDeploymentStatus("generated");
    }
  };

  // 修复：统一设置初始值
  const getInitialValues = () => {
    const initialValues: any = { type: currentNodeType };
    const schema = RESOURCE_SCHEMAS[currentNodeType];
    if (schema) {
      schema.fields.forEach((field: any) => {
        if (field.defaultValue !== undefined) {
          initialValues[field.name] = field.defaultValue;
        }
      });
    }
    return initialValues;
  };

  const renderFormField = (field: any) => {
    switch (field.type) {
      case "text":
        return <Input placeholder={field.placeholder} allowClear />;
      case "number":
        return (
          <InputNumber
            min={1}
            max={field.name === "port" ? 65535 : 100}
            style={{ width: "100%" }}
            placeholder={field.placeholder}
          />
        );
      case "select":
        return (
          <Select placeholder={`请选择${field.label}`}>
            {field.options?.map((opt: any) => (
              <Select.Option key={opt.value} value={opt.value}>
                {opt.label}
              </Select.Option>
            ))}
          </Select>
        );
      case "textarea":
        return (
          <Input.TextArea
            rows={6}
            placeholder={field.placeholder}
            style={{ fontFamily: "monospace" }}
          />
        );
      default:
        return <Input placeholder={field.placeholder} />;
    }
  };

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <div>
          <div
          style={{
            padding: "10px",
            background: "#f0f2f5",
            borderBottom: "1px solid #d9d9d9",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
        <div>
          <Button type="primary" onClick={addNode} style={{ marginRight: 10 }}>
            添加节点
          </Button>
          <Button
            type="primary"
            onClick={generateCompositeYAML}
            style={{ marginRight: 10 }}
          >
            生成复合YAML
          </Button>
          <Button
            type="primary"
            onClick={deployToCluster}
            disabled={deploymentStatus !== "generated"}
          >
            部署
          </Button>
        </div>

        <div>
          <Tag color="blue">节点数: {nodes.length}</Tag>
          <Tag color="green">连接数: {edges.length}</Tag>
          <Tag color="orange">
            资源类型: {Object.keys(RESOURCE_SCHEMAS).length}种
          </Tag>
          <Tag color={wsStatus === "connected" ? "green" : wsStatus === "error" ? "red" : "default"}>
            WebSocket: {wsStatus === "connected" ? "已连接" : wsStatus === "error" ? "错误" : "未连接"}
          </Tag>
        </div>
        </div>
      </div>

      <Steps
        current={
          deploymentStatus === "pending"
            ? 0
            : deploymentStatus === "generated"
            ? 1
            : deploymentStatus === "deploying"
            ? 2
            : 3
        }
        items={[
          { title: "设计", description: "拖拽节点配置" },
          { title: "生成", description: "YAML就绪" },
          { title: "部署", description: "应用部署中" },
          { title: "运行", description: "部署成功" },
        ]}
        style={{ padding: "10px 20px", background: "#fff" }}
      />

      <div style={{ flex: 1 }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          nodeTypes={nodeTypes}
          fitView
        >
          <Background />
          <Controls />
          <MiniMap />
        </ReactFlow>
      </div>

      <Modal
        title="添加Kubernetes资源"
        open={isModalVisible}
        width={600}
        onCancel={() => {
          setIsModalVisible(false);
          form.resetFields();
        }}
        footer={null}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={handleAddNode}
          initialValues={getInitialValues()} // 统一在这里设置初始值
        >
          <Form.Item
            label="资源类型"
            name="type"
            rules={[{ required: true, message: "请选择资源类型" }]}
          >
            <Select onChange={handleResourceTypeChange}>
              {Object.entries(RESOURCE_SCHEMAS).map(([key, schema]) => (
                <Select.Option key={key} value={key}>
                  {schema.label}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>

          {RESOURCE_SCHEMAS[currentNodeType]?.fields.map((field: any) => (
            <Form.Item
              key={field.name}
              label={field.label}
              name={field.name}
              rules={[
                {
                  required: field.required,
                  message: `请输入${field.label}`,
                },
              ]}
              // 移除了 initialValue 属性
            >
              {renderFormField(field)}
            </Form.Item>
          ))}

          <Form.Item>
            <Button type="primary" htmlType="submit" block>
              添加{RESOURCE_SCHEMAS[currentNodeType]?.label || "节点"}
            </Button>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="生成的复合YAML文件"
        open={isYamlModalVisible}
        width={800}
        onCancel={() => setIsYamlModalVisible(false)}
        footer={[
          <Button
            key="copy"
            onClick={() => {
              navigator.clipboard.writeText(yamlResult);
              message.success("YAML已复制到剪贴板");
            }}
          >
            复制到剪贴板
          </Button>,
          <Button key="deploy" type="primary" onClick={deployToCluster}>
            部署到集群
          </Button>,
          <Button key="close" onClick={() => setIsYamlModalVisible(false)}>
            关闭
          </Button>,
        ]}
      >
        <Alert
          message="部署顺序说明"
          description="ConfigMap → Deployment → Service（根据依赖关系自动排序）"
          type="info"
          style={{ marginBottom: 16 }}
        />
        <pre
          style={{
            background: "#f5f5f5",
            padding: "10px",
            borderRadius: "4px",
            maxHeight: "400px",
            overflow: "auto",
            fontSize: "12px",
          }}
        >
          {yamlResult}
        </pre>
      </Modal>
    </div>
  );
};

export default FlowEditor;

import React, { useState, useCallback, useEffect } from "react";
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
  NodeTypes,
} from "@xyflow/react";
import {
  Button,
  Card,
  Modal,
  message,
  Form,
  Input,
  Select,
  InputNumber,
  Tag,
  Alert,
  Steps,
  Space,
  Tooltip,
} from "antd";
import "antd/dist/reset.css";
import "@xyflow/react/dist/style.css";
import "./App.css";
import {
  RESOURCE_SCHEMAS,
  FlowNodeData,
  CustomNode,
} from "../src/types/resourceSchemas";

// 内联定义PodNode组件
const PodNode = ({ data }: { data: FlowNodeData }) => {
  const getStatusColor = () => {
    switch (data.status) {
      case "running":
        return "#52c41a";
      case "pending":
        return "#faad14";
      case "failed":
        return "#ff4d4f";
      default:
        return "#d9d9d9";
    }
  };

  return (
    <Card
      size="small"
      style={{
        width: 120,
        height: 60,
        border: `2px solid ${getStatusColor()}`,
        backgroundColor: "#fafafa",
        position: "relative",
        textAlign: "center",
      }}
      bodyStyle={{ padding: "8px" }}
    >
      <Handle
        type="target"
        position={Position.Top}
        style={{ background: "#555", width: 8, height: 8 }}
      />

      <div style={{ fontSize: 12, fontWeight: "bold" }}>{data.name}</div>
      <Tag color={getStatusColor()} style={{ marginTop: 4, fontSize: 10 }}>
        {data.status || "unknown"}
      </Tag>

      <Handle
        type="source"
        position={Position.Bottom}
        style={{ background: "#555", width: 8, height: 8 }}
      />
    </Card>
  );
};

// 定义节点类型
const nodeTypes = {
  deployment: ({ data }: { data: FlowNodeData }) => {
    // 根据状态设置颜色
    const getDeploymentStatusColor = () => {
      switch (data.status) {
        case "running":
          return "#52c41a"; // 绿色
        case "starting":
          return "#faad14"; // 黄色
        case "partial":
          return "#fa8c16"; // 橙色
        case "failed":
          return "#ff4d4f"; // 红色
        default:
          return "#1890ff"; // 默认蓝色
      }
    };

    const tooltipContent = (
      <div>
        <p>
          <strong>部署名称:</strong> {data.name}
        </p>
        <p>
          <strong>状态:</strong> {data.status || "pending"}
        </p>
        <p>
          <strong>副本数:</strong> {data.replicas || "1"}
        </p>
        <p>
          <strong>镜像:</strong> {data.image || "unknown"}
        </p>
        <p>
          <strong>端口:</strong> {data.port || "80"}
        </p>
        <p>
          <strong>命名空间:</strong> {data.namespace || "default"}
        </p>
        {data.createdAt && (
          <p>
            <strong>创建时间:</strong> {data.createdAt}
          </p>
        )}
      </div>
    );

    return (
      <Tooltip title={tooltipContent} placement="right">
        <Card
          title={`Deployment: ${data.name}`}
          size="small"
          style={{
            width: 200,
            border: `2px solid ${getDeploymentStatusColor()}`,
            backgroundColor: data.status === "running" ? "#f6ffed" : "#f0f8ff",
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
      </Tooltip>
    );
  },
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
  configmap: ({ data }: { data: FlowNodeData }) => (
    <Card
      title={`ConfigMap: ${data.name}`}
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
      {Object.entries(data)
        .filter(([key, value]) => key !== "type" && key !== "name" && value)
        .map(([key, value]) => (
          <p key={key} style={{ margin: "2px 0", fontSize: "12px" }}>
            <strong>{key}:</strong> {String(value)}
          </p>
        ))}
      <Handle
        type="source"
        position={Position.Right}
        style={{ background: "#555" }}
      />
    </Card>
  ),
  pod: PodNode,
};

// 定义初始节点和边的类型
const initialNodes: CustomNode[] = [];
const initialEdges: Edge[] = [];

const FlowEditor: React.FC = () => {
  // 浮动表单相关状态
  const [selectedNode, setSelectedNode] = useState<CustomNode | null>(null);
  const [isInfoModalVisible, setIsInfoModalVisible] = useState(false);
  // 使用正确的类型参数
  const [nodes, setNodes, onNodesChange] =
    useNodesState<CustomNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);

  const [isModalVisible, setIsModalVisible] = useState(false);
  const [currentNodeType, setCurrentNodeType] = useState("deployment");
  const [yamlResult, setYamlResult] = useState("");
  const [isYamlModalVisible, setIsYamlModalVisible] = useState(false);
  const [deploymentStatus, setDeploymentStatus] = useState("pending");
  const [form] = Form.useForm();
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [isBuildModalVisible, setIsBuildModalVisible] = useState(false);
  const [buildLogs, setBuildLogs] = useState<string | null>(null);

  // 初始化WebSocket连接
  useEffect(() => {
    const websocket = new WebSocket("ws://localhost:8080/ws");

    websocket.onopen = () => {
      console.log("WebSocket连接已建立");
      setWs(websocket);
      // 自动发送订阅消息，订阅所有 deployment 节点
      const deployments = nodes.filter((n) => n.type === "deployment");
      deployments.forEach((dep) => {
        websocket.send(
          JSON.stringify({
            action: "subscribe",
            name: dep.data.name,
            namespace: dep.data.namespace || "default",
          })
        );
      });
    };

    websocket.onerror = (error) => {
      console.error("WebSocket错误:", error);
      message.error("WebSocket连接失败");
    };

    websocket.onmessage = (event) => {
      try {
        const update = JSON.parse(event.data);
        
        // 处理Deployment状态更新
        if (update.type === "deployment" && update.deploymentId) {
          setNodes((nds) => {
            const updatedNodes = nds.map((node) => {
              if (node.type === "deployment" && node.data?.name === update.deploymentId) {
                return {
                  ...node,
                  data: {
                    ...node.data,
                    status: update.status || "pending",
                    namespace: update.namespace || "default",
                    createdAt: update.createdAt,
                    // 如果有副本信息，也更新
                    ...(update.replicas && {
                      replicas: `${update.replicas.available}/${update.replicas.desired}`,
                    }),
                  },
                };
              }
              return node;
            });
            return updatedNodes;
          });
          return; // 处理完deployment更新后直接返回
        }
        
        // 处理Pod状态更新（原有逻辑）
        // 根据 Pod 状态设置颜色
        let statusColor = "#d9d9d9";
        switch (update.status) {
          case "Running":
            statusColor = "#52c41a"; // 绿色
            break;
          case "Failed":
            statusColor = "#faad14"; // 橙色
            break;
          case "Pending":
            statusColor = "#d9d9d9"; // 灰色
            break;
          case "Succeeded":
            statusColor = "#52c41a"; // 绿色
            break;
          case "Unknown":
            statusColor = "#000000"; // 黑色
            break;
          default:
            statusColor = "#000000"; // 黑色
        }
        setNodes((nds) => {
          // 尝试通过多种方式匹配Pod节点
          const updatedNodes = nds.map((node) => {
            // 精确匹配：直接匹配podId
            if (node.id === update.podId) {
              return {
                ...node,
                data: {
                  ...node.data,
                  status: update.status || "pending",
                  statusColor,
                  logs: update.logs || "",
                  cpuUsage: update.cpuUsage || "0",
                  memoryUsage: update.memoryUsage || "0",
                },
              };
            }
            
            // 模糊匹配：如果后端的podId包含deployment名称，尝试匹配前端的Pod节点
            if (node.type === "pod" && node.data?.deploymentId) {
              const deploymentName = node.data.deploymentId;
              const podName = node.data.name;
              
              // 检查后端podId是否包含deployment名称
              if (update.podId.includes(deploymentName)) {
                // 进一步检查Pod索引是否匹配
                const podIndexMatch = node.id.match(/-(\d+)$/);
                const backendPodIndexMatch = update.podId.match(/-(\d+)$/);
                
                if (podIndexMatch && backendPodIndexMatch) {
                  const podIndex = parseInt(podIndexMatch[1]);
                  const backendPodIndex = parseInt(backendPodIndexMatch[1]);
                  
                  if (podIndex === backendPodIndex) {
                    return {
                      ...node,
                      data: {
                        ...node.data,
                        status: update.status || "pending",
                        statusColor,
                        logs: update.logs || "",
                        cpuUsage: update.cpuUsage || "0",
                        memoryUsage: update.memoryUsage || "0",
                      },
                    };
                  }
                }
              }
            }
            
            return node;
          });
          
          return updatedNodes;
        });
      } catch (error) {
        console.error("WebSocket消息解析错误:", error);
      }
    };

    return () => {
      websocket.close();
    };
  }, [nodes]);

  // 处理Pod状态更新
  const handlePodStatusUpdate = (update: any) => {
    // 已合并到 WebSocket onmessage 逻辑，无需单独函数
  };

  // 添加Pod节点
  const addPodNodes = useCallback(
    (replicas: number, deploymentName: string) => {
      const deploymentNode = nodes.find(
        (node) =>
          node.data?.name === deploymentName && node.type === "deployment"
      );

      if (!deploymentNode) {
        console.error("未找到对应的Deployment节点:", deploymentName);
        return;
      }

      const newPodNodes: CustomNode[] = [];
      const newEdges: Edge[] = [];
      
      // 获取实际的Pod列表
      fetch(`http://localhost:8081/pods?deployment=${deploymentName}&namespace=default`)
        .then(response => response.json())
        .then(actualPods => {
          console.log("获取到实际Pod列表:", actualPods);
          
          // 使用实际的Pod名称创建节点
          actualPods.forEach((pod: any, index: number) => {
            const podNode: CustomNode = {
              id: pod.name, // 使用实际的Pod名称作为ID
              type: "pod",
              position: {
                x: deploymentNode.position.x + index * 180,
                y: deploymentNode.position.y + 120,
              },
              data: {
                type: "Pod",
                name: pod.name,
                status: pod.status || "pending",
                deploymentId: deploymentName,
                cpuUsage: pod.cpuUsage || "0",
                memoryUsage: pod.memoryUsage || "0",
                restartCount: pod.restartCount || "0",
                nodeName: pod.nodeName || "unknown",
                uptime: pod.uptime || "0s",
              },
            };
            newPodNodes.push(podNode);

            const newEdge: Edge = {
              id: `edge-${deploymentNode.id}-${pod.name}`,
              source: deploymentNode.id,
              target: pod.name,
            };
            newEdges.push(newEdge);
          });

          setNodes((nds) => [...nds, ...newPodNodes]);
          setEdges((eds) => [...eds, ...newEdges]);

          message.success(`已创建 ${actualPods.length} 个Pod节点`);
        })
        .catch(error => {
          console.error("获取Pod列表失败:", error);
          // 降级到原来的创建方式
          const timestamp = Date.now();
          const randomStr = Math.random().toString(36).substr(2, 9);

          for (let i = 0; i < replicas; i++) {
            const podId = `${deploymentName}-${timestamp.toString(36)}-${randomStr}-${i}`;

            const podNode: CustomNode = {
              id: podId,
              type: "pod",
              position: {
                x: deploymentNode.position.x + i * 180,
                y: deploymentNode.position.y + 120,
              },
              data: {
                type: "Pod",
                name: `${deploymentName}-pod-${i}`,
                status: "pending",
                deploymentId: deploymentName,
                cpuUsage: "0",
                memoryUsage: "0",
              },
            };
            newPodNodes.push(podNode);

            const newEdge: Edge = {
              id: `edge-${deploymentNode.id}-${podId}-${timestamp}-${randomStr}`,
              source: deploymentNode.id,
              target: podId,
            };
            newEdges.push(newEdge);
          }

          setNodes((nds) => [...nds, ...newPodNodes]);
          setEdges((eds) => [...eds, ...newEdges]);

          message.success(`已创建 ${replicas} 个Pod节点`);
        });
    },
    [nodes, setNodes, setEdges]
  );

  // 表单提交处理
  const handleFormSubmit = (values: any) => {
    const { type, steps, ...config } = values;
    // steps 兼容 DynamicResourceForm 的 steps 字段
    const nodeSteps = steps || config.steps || [];
    const newNode: CustomNode = {
      id: `${type}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      type: type, // React Flow节点类型使用资源类型
      position: { x: Math.random() * 300, y: Math.random() * 300 },
      data: {
        type: RESOURCE_SCHEMAS[type]?.label || type, // 显示用的类型标签
        name: values.name,
        ...config,
        steps: nodeSteps,
      },
    };

    setNodes((nds) => [...nds, newNode]);

    if (type === "deployment") {
      // 为新添加的Deployment节点建立WebSocket订阅
      if (ws && ws.readyState === WebSocket.OPEN) {
        const deploymentName = values.name;
        const namespace = values.namespace || "default";
        console.log(`新添加deployment节点，建立订阅: ${deploymentName}`);
        ws.send(
          JSON.stringify({
            action: "subscribe",
            name: deploymentName,
            namespace: namespace,
          })
        );
        message.success(`"${RESOURCE_SCHEMAS[type]?.label}"节点添加成功，已建立监控订阅`);
      } else {
        message.success(`"${RESOURCE_SCHEMAS[type]?.label}"节点添加成功`);
      }
      
      // Pod节点将在部署成功后创建，这里不再重复创建
      // const replicas = values.replicas || 1;
      // setTimeout(() => {
      //   addPodNodes(replicas, values.name);
      // }, 100);
    }

    setIsModalVisible(false);
    form.resetFields();
  };

  // 连接处理
  const onConnect = useCallback(
    (params: Connection) => setEdges((eds) => addEdge(params, eds)),
    [setEdges]
  );

  const addNode = () => setIsModalVisible(true);

  const handleResourceTypeChange = (value: string) => {
    setCurrentNodeType(value);
    form.resetFields();
  };

  // 生成复合YAML
  const generateCompositeYAML = async () => {
    if (nodes.length === 0) {
      message.warning("请先在画布上添加节点");
      return;
    }

    const compositeRequest = {
      applicationName: "frontend-app",
      resources: nodes.map((node) => ({
        id: node.id,
        type: node.type || "unknown",
        name: node.data?.name || "unnamed",
        config: node.data || {},
      })),
      dependencies: edges.map((edge) => ({
        from: edge.source,
        to: edge.target,
      })),
    };

    try {
      const response = await fetch("http://localhost:8080/generate-yaml", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(compositeRequest),
      });

      if (response.ok) {
        const result = await response.json();
        setYamlResult(result.yaml);
        setIsYamlModalVisible(true);
        setDeploymentStatus("generated");
        message.success("复合YAML生成成功！");
      } else {
        message.error(`生成失败: ${response.statusText}`);
      }
    } catch (error) {
      message.error("网络请求失败，请确保后端服务已启动");
      console.error("生成YAML错误:", error);
    }
  };

  // 真实部署到集群：调用后端 /apply
  const deployToCluster = async () => {
    if (nodes.length === 0) {
      message.warning("请先在画布上添加节点");
      return;
    }

    const compositeRequest = {
      applicationName: "frontend-app",
      resources: nodes.map((node) => ({
        id: node.id,
        type: node.type || "unknown",
        name: node.data?.name || "unnamed",
        config: node.data || {},
      })),
      dependencies: edges.map((edge) => ({
        from: edge.source,
        to: edge.target,
      })),
    };

    setDeploymentStatus("deploying");
    message.info("开始向集群应用资源...");

    try {
      const resp = await fetch("http://localhost:8080/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(compositeRequest),
      });

      const result = await resp.json();
      if (resp.ok) {
        // 显示后端返回的每个资源结果
        console.log("apply result:", result);
        message.success("资源已发送到后端，查看结果控制台或后端响应");
        setDeploymentStatus("running");

        // 如果部署成功，尝试根据 deployment 的 replicas 创建 Pod 节点展示
        nodes.forEach((node) => {
          if (node.type === "deployment") {
            const replicas = node.data?.replicas || 1;
            const deploymentName = node.data?.name;
            
            // 检查是否已存在该deployment的pod节点
            const existingPods = nodes.filter(n => 
              n.type === "pod" && 
              n.data?.deploymentId === deploymentName
            );
            
            // 如果已存在pod节点，跳过创建
            if (existingPods.length === 0) {
              addPodNodes(replicas, deploymentName);
            } else {
              console.log(`Deployment ${deploymentName} 的Pod节点已存在，跳过创建`);
            }
          }
        });
      } else {
        message.error(`部署失败: ${result.error || resp.statusText}`);
        setDeploymentStatus("failed");
      }
    } catch (err) {
      console.error("deployToCluster error:", err);
      message.error("部署到集群时出错，请检查后端服务和网络连接");
      setDeploymentStatus("failed");
    }
  };

  const getInitialValues = () => {
    const initialValues: any = {};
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
        return <Input placeholder={field.placeholder} />;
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
      default:
        return <Input placeholder={field.placeholder} />;
    }
  };

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      {/* 状态栏 */}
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
            onClick={() => setIsBuildModalVisible(true)}
            style={{ marginRight: 10 }}
          >
            构建并部署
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
          <Tag color="orange">状态: {deploymentStatus}</Tag>
        </div>
      </div>

      {/* 步骤指示器 */}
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

      {/* 流图区域 */}
      <div style={{ flex: 1 }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          nodeTypes={nodeTypes}
          fitView
          onNodeClick={(_, node) => {
            setSelectedNode(node as CustomNode);
            setIsInfoModalVisible(true);
          }}
        >
          <Background />
          <Controls />
          <MiniMap
            nodeColor={(n) =>
              typeof n.data?.statusColor === "string"
                ? n.data.statusColor
                : "#1890ff"
            }
          />
        </ReactFlow>
      </div>

      {/* 浮动表单：显示节点部署信息 */}
      <Modal
        open={isInfoModalVisible}
        title={
          selectedNode
            ? `${selectedNode.data?.type}: ${selectedNode.data?.name}`
            : "节点信息"
        }
        onCancel={() => setIsInfoModalVisible(false)}
        footer={null}
      >
        {selectedNode && (
          <div>
            {Object.entries(selectedNode.data).map(([key, value]) => (
              <div key={key} style={{ marginBottom: 8 }}>
                <b>{key}:</b> {String(value)}
              </div>
            ))}
            <Button
              danger
              style={{ marginTop: 16 }}
              onClick={() => {
                setNodes(nodes.filter((n) => n.id !== selectedNode.id));
                setIsInfoModalVisible(false);
              }}
            >
              删除该节点
            </Button>
          </div>
        )}
      </Modal>

      {/* 添加节点模态框 */}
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
          onFinish={handleFormSubmit}
          initialValues={getInitialValues()}
        >
          <Form.Item
            label="资源类型"
            name="type"
            rules={[{ required: true, message: "请选择资源类型" }]}
          >
            <Select onChange={handleResourceTypeChange}>
              {Object.keys(RESOURCE_SCHEMAS).map((key) => (
                <Select.Option key={key} value={key}>
                  {RESOURCE_SCHEMAS[key].label}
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
                { required: field.required, message: `请输入${field.label}` },
              ]}
            >
              {renderFormField(field)}
            </Form.Item>
          ))}

          <Form.Item>
            <Space>
              <Button type="primary" htmlType="submit">
                添加{RESOURCE_SCHEMAS[currentNodeType]?.label || "节点"}
              </Button>
              <Button onClick={() => form.resetFields()}>重置</Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* YAML结果模态框 */}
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

      {/* 构建并部署模态框 */}
      <Modal
        title="构建并部署"
        open={isBuildModalVisible}
        onCancel={() => setIsBuildModalVisible(false)}
        footer={null}
      >
        <Form
          layout="vertical"
          onFinish={async (values) => {
            const compositeRequest = {
              applicationName: "frontend-app",
              resources: nodes.map((node) => ({
                id: node.id,
                type: node.type || "unknown",
                name: node.data?.name || "unnamed",
                config: node.data || {},
              })),
              dependencies: edges.map((edge) => ({
                from: edge.source,
                to: edge.target,
              })),
            };

            setBuildLogs(null);
            try {
              const resp = await fetch(
                "http://localhost:8080/build-and-deploy",
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    composite: compositeRequest,
                    build: {
                      image: values.image,
                      contextPath: values.contextPath,
                    },
                  }),
                }
              );
              const res = await resp.json();
              if (resp.ok) {
                setBuildLogs(
                  `Build output:\n${res.buildOutput}\n\nPush output:\n${
                    res.pushOutput
                  }\n\nApply results:\n${JSON.stringify(res.results, null, 2)}`
                );
                message.success("构建并部署完成，查看下方日志");
              } else {
                setBuildLogs(`Error: ${JSON.stringify(res)}`);
                message.error("构建或部署失败，请查看日志");
              }
            } catch (err) {
              setBuildLogs(`Exception: ${err}`);
              message.error("构建请求失败");
            }
          }}
        >
          <Form.Item
            label="镜像名称 (image)"
            name="image"
            rules={[{ required: true }]}
          >
            <Input placeholder="例如: docker.io/yourname/demo:dev" />
          </Form.Item>
          <Form.Item label="构建上下文路径 (contextPath)" name="contextPath">
            <Input placeholder="后端可访问的路径，默认: . (仓库根)" />
          </Form.Item>
          <Form.Item>
            <Space>
              <Button type="primary" htmlType="submit">
                开始构建并部署
              </Button>
              <Button onClick={() => setIsBuildModalVisible(false)}>
                取消
              </Button>
            </Space>
          </Form.Item>
        </Form>

        {buildLogs !== null && (
          <pre
            style={{
              whiteSpace: "pre-wrap",
              marginTop: 12,
              background: "#f5f5f5",
              padding: 10,
              maxHeight: 300,
              overflow: "auto",
            }}
          >
            {buildLogs}
          </pre>
        )}
      </Modal>
    </div>
  );
};

export default FlowEditor;

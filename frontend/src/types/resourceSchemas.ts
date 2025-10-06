export interface ResourceField {
  name: string;
  label: string;
  type: "text" | "number" | "select" | "keyValue" | "textarea";
  required?: boolean;
  placeholder?: string;
  options?: { label: string; value: string }[];
  defaultValue?: any;
}

export interface ResourceSchema {
  type: string;
  label: string;
  description: string;
  fields: ResourceField[];
  apiVersion: string;
}

export const RESOURCE_SCHEMAS: { [key: string]: ResourceSchema } = {
  deployment: {
    type: "Deployment",
    label: "部署 (Deployment)",
    description: "用于管理无状态应用的部署",
    apiVersion: "apps/v1",
    fields: [
      {
        name: "name",
        label: "资源名称",
        type: "text",
        required: true,
        placeholder: "例如: frontend",
      },
      {
        name: "namespace",
        label: "命名空间",
        type: "text",
        defaultValue: "default",
        placeholder: "默认: default",
      },
      {
        name: "replicas",
        label: "副本数量",
        type: "number",
        defaultValue: 1,
        required: true,
      },
      {
        name: "image",
        label: "容器镜像",
        type: "text",
        required: true,
        placeholder: "例如: ubuntu:latest",
      },
      {
        name: "port",
        label: "容器端口",
        type: "number",
        defaultValue: 80,
        required: true,
      },
      {
        name: "cpuLimit",
        label: "CPU限制",
        type: "text",
        defaultValue: "500m",
        placeholder: "例如: 500m (500毫核)",
      },
      {
        name: "memoryLimit",
        label: "内存限制",
        type: "text",
        defaultValue: "512Mi",
        placeholder: "例如: 512Mi (512兆字节)",
      },
      {
        name: "envFrom",
        label: "环境变量配置",
        type: "text",
        placeholder: "例如: configMapRef: name=app-config",
      },
      {
        name: "workflow",
        label: "工作流YAML配置",
        type: "textarea",
        placeholder: `steps:
  - name: Update Env
    run: apt-get update && apt-get upgrade -y
  - name: Install Rust Toolchain
    run: apt-get install -y curl git && curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y && export PATH=$PATH:~/.cargo/bin && rustup default stable
  - name: Checkout
    run: git clone https://github.com/example/repo.git
  - name: Build
    run: cd repo && cargo build --release`,
      },
      {
        name: "steps",
        label: "工作流步骤",
        type: "textarea",
        placeholder: `执行步骤列表，每个步骤需要 name 和 run 字段，例如：
[
  {
    "name": "Update Env",
    "run": "apt-get update && apt-get upgrade -y"
  },
  {
    "name": "Install Tools",
    "run": "apt-get install -y git curl"
  }
]`,
        required: false,
      },
    ],
  },
  service: {
    type: "Service",
    label: "服务 (Service)",
    description: "为Pod提供网络访问和负载均衡",
    apiVersion: "v1",
    fields: [
      {
        name: "name",
        label: "服务名称",
        type: "text",
        required: true,
        placeholder: "例如: frontend-svc",
      },
      {
        name: "type",
        label: "服务类型",
        type: "select",
        options: [
          { label: "ClusterIP (集群内部)", value: "ClusterIP" },
          { label: "NodePort (节点端口)", value: "NodePort" },
          { label: "LoadBalancer (负载均衡器)", value: "LoadBalancer" },
        ],
        defaultValue: "LoadBalancer",
        required: true,
      },
      {
        name: "port",
        label: "服务端口",
        type: "number",
        defaultValue: 80,
        required: true,
      },
      {
        name: "targetPort",
        label: "目标端口",
        type: "number",
        defaultValue: 80,
        required: true,
      },
      {
        name: "selector",
        label: "选择器标签",
        type: "text",
        placeholder: "例如: app=frontend",
        required: true,
      },
    ],
  },
  configmap: {
    type: "ConfigMap",
    label: "配置映射 (ConfigMap)",
    description: "存储非敏感的配置数据",
    apiVersion: "v1",
    fields: [
      {
        name: "name",
        label: "配置名称",
        type: "text",
        required: true,
        placeholder: "例如: app-config",
      },
      {
        name: "data",
        label: "配置数据",
        type: "textarea",
        placeholder:
          '键值对配置，如: {\n  "ENV": "production",\n  "LOG_LEVEL": "info"\n}',
        required: true,
      },
    ],
  },
};

export interface FlowNodeData {
  type: string;
  name: string;
  [key: string]: any;
}

export interface CustomNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: FlowNodeData;
}

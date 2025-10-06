const isDev = process.env.NODE_ENV === "development";

// 动态获取后端端口
const getBackendPort = () => {
  // 优先使用环境变量
  const envPort = process.env.REACT_APP_BACKEND_PORT || process.env.BACKEND_PORT;
  if (envPort) return envPort;
  
  // 如果没有环境变量，尝试从代理配置获取
  // 注意：这里假设代理配置已经正确设置了端口
  return "8081"; // 默认端口
};

const backendPort = getBackendPort();
const backendHost = isDev ? `localhost:${backendPort}` : window.location.host;

export const API_PATHS = {
  WS_URL: `ws://${backendHost}/ws`,
  GENERATE_YAML: "/api/generate-yaml",
  DEPLOY: "/api/deploy",
  HEALTH_CHECK: "/api/health",
};

const config = {
  API_PATHS,
};

export default config;

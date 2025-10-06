const { createProxyMiddleware } = require('http-proxy-middleware');
const http = require('http');
const net = require('net');

// 同步检查端口是否可用
function checkPortSync(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => {
      resolve(false);
    });
    server.once('listening', () => {
      server.close();
      resolve(true);
    });
    server.listen(port, 'localhost');
  });
}

// 同步检查后端服务是否运行
function checkBackendService(port) {
  return new Promise((resolve) => {
    const options = {
      hostname: 'localhost',
      port: port,
      path: '/health',
      method: 'GET',
      timeout: 1000
    };
    
    const req = http.request(options, (res) => {
      if (res.statusCode === 200) {
        resolve(true);
      } else {
        resolve(false);
      }
    });
    
    req.on('error', () => {
      resolve(false);
    });
    
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    
    req.end();
  });
}

// 查找运行的后端服务
async function findRunningBackend() {
  const ports = [8081, 8080, 8082, 8083, 8084, 8085];
  
  for (const port of ports) {
    try {
      const isRunning = await checkBackendService(port);
      if (isRunning) {
        console.log(`发现后端服务运行在端口 ${port}`);
        return port;
      }
    } catch (error) {
      // 继续尝试下一个端口
    }
  }
  
  return null;
}

module.exports = async function(app) {
  // 获取后端端口
  let backendPort = process.env.REACT_APP_BACKEND_PORT || process.env.BACKEND_PORT;
  
  // 如果没有环境变量，尝试查找运行的后端服务
  if (!backendPort) {
    const runningPort = await findRunningBackend();
    backendPort = runningPort || '8081'; // 默认端口
  }
  
  const backendUrl = `http://localhost:${backendPort}`;
  console.log(`代理配置: 后端服务地址 ${backendUrl}`);
  
  app.use(
    "/api",
    createProxyMiddleware({
      target: backendUrl,
      changeOrigin: true,
      pathRewrite: {
        "^/api": "", // 移除/api前缀
      },
    })
  );
  
  // 添加WebSocket代理
  app.use(
    "/ws",
    createProxyMiddleware({
      target: backendUrl,
      ws: true,
      changeOrigin: true,
    })
  );
};

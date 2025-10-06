import React from "react";
import { Card, Tag, Tooltip } from "antd";
import { Handle, Position } from "@xyflow/react";
import { FlowNodeData } from "../src/types/resourceSchemas";

interface PodNodeProps {
  data: FlowNodeData;
}

const PodNode: React.FC<PodNodeProps> = ({ data }) => {
  // 根据状态设置颜色
  const getStatusColor = () => {
    switch (data.status) {
      case "running":
        return "#52c41a"; // 绿色
      case "pending":
        return "#faad14"; // 黄色
      case "failed":
        return "#ff4d4f"; // 红色
      default:
        return "#d9d9d9"; // 灰色
    }
  };

  return (
    <Tooltip
      title={
        <div>
          <p>
            <strong>状态:</strong> {data.status || "unknown"}
          </p>
          <p>
            <strong>CPU使用:</strong> {data.cpuUsage || "0"}
          </p>
          <p>
            <strong>内存使用:</strong> {data.memoryUsage || "0"}
          </p>
          <p>
            <strong>所属部署:</strong> {data.deploymentId || "unknown"}
          </p>
        </div>
      }
      placement="right"
    >
      <Card
        size="small"
        style={{
          width: 120,
          height: 60,
          border: `2px solid ${getStatusColor()}`,
          backgroundColor: "#fafafa",
          position: "relative",
          textAlign: "center",
          padding: 0,
          overflow: "hidden",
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
    </Tooltip>
  );
};

export default PodNode;

import React, { useState } from "react";
import {
  Form,
  Input,
  Select,
  InputNumber,
  Button,
  Card,
  Divider,
  Alert,
  Space,
  Tag,
} from "antd";
import { MinusCircleOutlined, PlusOutlined } from "@ant-design/icons";
import { RESOURCE_SCHEMAS, ResourceSchema } from "../src/types/resourceSchemas";

interface DynamicResourceFormProps {
  onFormSubmit: (data: any) => void;
  initialValues?: any;
}

const DynamicResourceForm: React.FC<DynamicResourceFormProps> = ({
  onFormSubmit,
  initialValues,
}) => {
  const [form] = Form.useForm();
  const [selectedResource, setSelectedResource] =
    useState<string>("deployment");

  const currentSchema: ResourceSchema = RESOURCE_SCHEMAS[selectedResource];

  // 工作流步骤
  const [workflowSteps, setWorkflowSteps] = useState<
    { name: string; run: string }[]
  >([]);

  // 拖拽排序支持
  const moveStep = (from: number, to: number) => {
    if (from === to) return;
    const newSteps = [...workflowSteps];
    const [moved] = newSteps.splice(from, 1);
    newSteps.splice(to, 0, moved);
    setWorkflowSteps(newSteps);
  };

  const onFinish = (values: any) => {
    const resourceData = {
      resourceType: selectedResource,
      apiVersion: currentSchema.apiVersion,
      kind: currentSchema.type,
      metadata: {
        name: values.name,
        namespace: values.namespace || "default",
      },
      spec: { ...values, steps: workflowSteps },
    };
    onFormSubmit(resourceData);
  };

  return (
    <Card
      title="Kubernetes资源定义"
      style={{ maxWidth: 800, margin: "20px auto" }}
      extra={<Tag color="blue">API版本: {currentSchema.apiVersion}</Tag>}
    >
      <div style={{ marginBottom: 24 }}>
        <label style={{ fontWeight: "bold", marginRight: 16 }}>
          选择资源类型:
        </label>
        <Select
          value={selectedResource}
          onChange={setSelectedResource}
          style={{ width: 200 }}
          options={Object.keys(RESOURCE_SCHEMAS).map((key) => ({
            label: RESOURCE_SCHEMAS[key].label,
            value: key,
          }))}
        />
      </div>

      <Alert
        message={currentSchema.label}
        description={currentSchema.description}
        type="info"
        style={{ marginBottom: 16 }}
      />

      <Form
        form={form}
        layout="vertical"
        onFinish={onFinish}
        initialValues={initialValues}
      >
        {currentSchema.fields.map((field) => (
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
          >
            {field.type === "number" ? (
              <InputNumber
                min={1}
                max={65535}
                style={{ width: "100%" }}
                placeholder={field.placeholder}
              />
            ) : field.type === "select" ? (
              <Select
                placeholder={`请选择${field.label}`}
                options={field.options}
              />
            ) : field.type === "textarea" ? (
              <Input.TextArea
                rows={4}
                placeholder={field.placeholder}
                allowClear
              />
            ) : (
              <Input placeholder={field.placeholder} allowClear />
            )}
          </Form.Item>
        ))}

        {/* steps 命令数组输入区块 */}
        {selectedResource === "deployment" && (
          <Card
            title="工作流 Steps（每步名称+命令）"
            style={{ marginBottom: 16 }}
          >
            {workflowSteps.map(
              (step: { name: string; run: string }, idx: number) => (
                <Space key={idx} style={{ display: "flex", marginBottom: 8 }}>
                  <Input
                    placeholder="步骤名称"
                    value={step.name}
                    onChange={(e) => {
                      const newSteps = [...workflowSteps];

                      newSteps[idx].name = e.target.value;
                      newSteps[idx].name = e.target.value;
                      setWorkflowSteps(newSteps);
                    }}
                    style={{ width: 120 }}
                  />
                  <Input
                    placeholder="执行命令"
                    value={step.run}
                    onChange={(e) => {
                      const newSteps = [...workflowSteps];
                      newSteps[idx].run = e.target.value;
                      setWorkflowSteps(newSteps);
                    }}
                    style={{ width: 320 }}
                  />
                  <Button
                    onClick={() => moveStep(idx, idx - 1)}
                    disabled={idx === 0}
                  >
                    ↑
                  </Button>
                  <Button
                    onClick={() => moveStep(idx, idx + 1)}
                    disabled={idx === workflowSteps.length - 1}
                  >
                    ↓
                  </Button>
                  <Button
                    danger
                    onClick={() => {
                      setWorkflowSteps(
                        workflowSteps.filter((_: any, i: number) => i !== idx)
                      );
                    }}
                  >
                    删除
                  </Button>
                </Space>
              )
            )}
            <Button
              type="dashed"
              onClick={() =>
                setWorkflowSteps([...workflowSteps, { name: "", run: "" }])
              }
            >
              添加步骤
            </Button>
            <Divider />
            <div style={{ marginTop: 8 }}>
              <b>命令执行顺序预览：</b>
              <ol>
                {workflowSteps.map(
                  (step: { name: string; run: string }, idx: number) => (
                    <li key={idx} style={{ fontSize: 13 }}>
                      <span style={{ color: "#1890ff", marginRight: 8 }}>
                        {step.name || `步骤${idx + 1}`}
                      </span>
                      <span>{step.run}</span>
                    </li>
                  )
                )}
              </ol>
            </div>
          </Card>
        )}

        <Divider />

        <Form.Item>
          <Space>
            <Button type="primary" htmlType="submit">
              生成YAML配置
            </Button>
            <Button onClick={() => form.resetFields()}>重置表单</Button>
          </Space>
        </Form.Item>
      </Form>
    </Card>
  );
};

export default DynamicResourceForm;

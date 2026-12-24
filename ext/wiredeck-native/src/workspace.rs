//! Git-friendly YAML workspace reader/writer, demo project seeder, and
//! non-destructive Case vs Spec persistence.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

mod endpoint_batch;
pub use endpoint_batch::{batch_edit_endpoints, delete_folders};

use crate::{
    env::resolve_variables,
    model::{
        AssertionRule, AuthConfig, EndpointDoc, EndpointStatus, EnvNetworkConfig, EnvironmentDoc,
        ExtractRule, FolderDoc, KvParam, McpMountSpec, McpToolSnapshot, PipelineSpec, ProjectData,
        ProjectSettingsDoc, ProtocolKind, SavedCase, SchemaDoc, SpecDiffPreview, WsEventSpec,
    },
    schema,
    storage::{self, Storage},
};

// ---------------------------------------------------------------------------
// On-disk YAML DTOs conforming to docs/ARCHITECTURE.md Section 6
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct ProjectYaml {
    schema_version: u32,
    name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    version: String,
    description: String,
    default_environment: String,
    auth: AuthConfig,
    headers: Vec<SimpleHeaderYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    query: Vec<SimpleHeaderYaml>,
    globals: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "is_pipeline_empty")]
    pipeline: PipelineYaml,
    protos: ProtosConfigYaml,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct ProtosConfigYaml {
    include_dirs: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SimpleHeaderYaml {
    name: String,
    value: String,
    #[serde(default = "default_true")]
    enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct EnvironmentYaml {
    schema_version: u32,
    name: String,
    color: String,
    network: EnvNetworkConfig,
    services: BTreeMap<String, String>,
    variables: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SchemaFileYaml {
    schema_version: u32,
    name: String,
    description: String,
    schema: JsonValue,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct FolderFileYaml {
    schema_version: u32,
    name: String,
    description: String,
    order: i32,
    service: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    path_prefix: String,
    auth: AuthConfig,
    headers: Vec<SimpleHeaderYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    query: Vec<SimpleHeaderYaml>,
    #[serde(default, skip_serializing_if = "is_pipeline_empty")]
    pipeline: PipelineYaml,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SpecParamYaml {
    name: String,
    #[serde(rename = "type", default = "default_string_type")]
    param_type: String,
    required: bool,
    description: String,
    example: String,
    #[serde(rename = "enum", default, skip_serializing_if = "Vec::is_empty")]
    enum_values: Vec<String>,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    value: String,
}

fn default_string_type() -> String {
    "string".to_owned()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SpecBodyYaml {
    content_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    body_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    schema: Option<JsonValue>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    example: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SpecResponseYaml {
    description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    schema: Option<JsonValue>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct WsHeartbeatYaml {
    enabled: bool,
    interval_ms: u32,
    mode: String,
    payload: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct WsEventItemYaml {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    match_expr: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    format: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    schema: Option<JsonValue>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    example: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct WsEventsYaml {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    send: Vec<WsEventItemYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    receive: Vec<WsEventItemYaml>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct McpTransportYaml {
    #[serde(rename = "type")]
    transport_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    command: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    args: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    cwd: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    url: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct McpToolYaml {
    name: String,
    description: String,
    #[serde(rename = "inputSchema", default)]
    input_schema: JsonValue,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct McpSnapshotYaml {
    protocol_version: String,
    synced_at: String,
    #[serde(default)]
    tools: Vec<McpToolYaml>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct GrpcSchemaSourceYaml {
    mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    proto_file: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct GrpcRpcYaml {
    service_name: String,
    method_name: String,
    call_type: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct EndpointSpecYaml {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    headers: Vec<SpecParamYaml>,
    #[serde(default, alias = "path_params", skip_serializing_if = "Vec::is_empty")]
    path: Vec<SpecParamYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    query: Vec<SpecParamYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    prompt_variables: Vec<SpecParamYaml>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    body: Option<SpecBodyYaml>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    body_template: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    benchmark_output: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    responses: BTreeMap<String, SpecResponseYaml>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    events: Option<WsEventsYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    required_env: Vec<SpecParamYaml>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    snapshot: Option<McpSnapshotYaml>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct ExtractRuleYaml {
    var: String,
    from: String,
    expr: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct PipelineYaml {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    extract: Vec<ExtractRuleYaml>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    assertions: Vec<AssertionRule>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pre_script: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    post_script: String,
}

fn is_pipeline_empty(p: &PipelineYaml) -> bool {
    p.extract.is_empty()
        && p.assertions.is_empty()
        && p.pre_script.trim().is_empty()
        && p.post_script.trim().is_empty()
}

fn pipeline_yaml_to_spec(dto: PipelineYaml) -> PipelineSpec {
    PipelineSpec {
        extract: dto
            .extract
            .into_iter()
            .map(|e| ExtractRule {
                var_name: e.var,
                source: e.from,
                expr: e.expr,
            })
            .collect(),
        assertions: dto.assertions,
        pre_script: dto.pre_script,
        post_script: dto.post_script,
    }
}

fn pipeline_spec_to_yaml(spec: &PipelineSpec) -> PipelineYaml {
    PipelineYaml {
        extract: spec
            .extract
            .iter()
            .filter(|e| !e.var_name.trim().is_empty())
            .map(|e| ExtractRuleYaml {
                var: e.var_name.clone(),
                from: e.source.clone(),
                expr: e.expr.clone(),
            })
            .collect(),
        assertions: spec
            .assertions
            .iter()
            .filter(|a| !a.expr.trim().is_empty() || !a.name.trim().is_empty())
            .cloned()
            .collect(),
        pre_script: spec.pre_script.clone(),
        post_script: spec.post_script.clone(),
    }
}

fn simple_params_to_kv(list: Vec<SimpleHeaderYaml>) -> Vec<KvParam> {
    list.into_iter()
        .map(|h| KvParam {
            key: h.name,
            value: h.value,
            enabled: h.enabled,
            param_type: "string".to_owned(),
            ..KvParam::default()
        })
        .collect()
}

fn kv_to_simple_params(list: &[KvParam]) -> Vec<SimpleHeaderYaml> {
    list.iter()
        .filter(|h| !h.key.trim().is_empty())
        .map(|h| SimpleHeaderYaml {
            name: h.key.clone(),
            value: h.value.clone(),
            enabled: h.enabled,
        })
        .collect()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct CaseYaml {
    id: String,
    name: String,
    #[serde(default, alias = "path_params", skip_serializing_if = "BTreeMap::is_empty")]
    path: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    headers: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    query: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    body_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    body: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    variables: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    assertions: Vec<AssertionRule>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct EndpointFileYaml {
    schema_version: u32,
    kind: ProtocolKind,
    name: String,
    status: EndpointStatus,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    service: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    method: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    description: String,
    #[serde(default)]
    auth: AuthConfig,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    adapter: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mcp_mounts: Vec<McpMountSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    subprotocols: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    heartbeat: Option<WsHeartbeatYaml>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transport: Option<McpTransportYaml>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    schema_source: Option<GrpcSchemaSourceYaml>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rpc: Option<GrpcRpcYaml>,
    #[serde(default)]
    spec: EndpointSpecYaml,
    #[serde(default)]
    pipeline: PipelineYaml,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    cases: Vec<CaseYaml>,
}

// ---------------------------------------------------------------------------
// Project ID helper & Demo Project Seeding
// ---------------------------------------------------------------------------

/// Computes a deterministic short project ID from a canonical root path.
pub fn project_id_for_path(root: &Path) -> String {
    use sha2::{Digest, Sha256};
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let hash = Sha256::digest(canonical.to_string_lossy().as_bytes());
    let mut hex = String::with_capacity(16);
    for b in &hash[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    format!("proj_{hex}")
}

/// Ensures a showcase multi-protocol demo project exists under `base_dir/demo-project`.
pub fn ensure_demo_project(base_dir: &Path) -> Result<PathBuf, String> {
    let demo_dir = base_dir.join("demo-project");
    if demo_dir.join("project.yaml").exists() {
        return Ok(demo_dir);
    }
    seed_demo_project(&demo_dir)?;
    Ok(demo_dir)
}

/// Writes the complete showcase multi-protocol YAML project to `root`.
pub fn seed_demo_project(root: &Path) -> Result<(), String> {
    let dirs = [
        root.join("environments"),
        root.join("schemas"),
        root.join("protos/order/v1"),
        root.join("mcp"),
        root.join("collections/order"),
        root.join("collections/ai"),
    ];
    for d in &dirs {
        fs::create_dir_all(d).map_err(|e| format!("mkdir {}: {e}", d.display()))?;
    }

    write_text(
        &root.join(".gitignore"),
        "environments/.env.local\n.DS_Store\n",
    )?;

    write_text(
        &root.join("project.yaml"),
        r#"schema_version: 1
name: Payment Platform API
description: 支付与订单核心域全协议示例集合（HTTP / WebSocket / AI SSE / MCP / gRPC）
default_environment: staging
auth:
  auth_type: bearer
  token: "{{access_token}}"
headers:
  - name: X-Client-Name
    value: wiredeck
    enabled: true
globals:
  api_version: v1
  default_currency: CNY
protos:
  include_dirs:
    - "./protos"
"#,
    )?;

    write_text(
        &root.join("environments/local.yaml"),
        r##"schema_version: 1
name: Local 本地开发
color: "#22c55e"
network:
  proxy: direct
  insecure_tls: true
  timeout_ms: 15000
services:
  default: "http://127.0.0.1:8080"
  ai_gateway: "http://127.0.0.1:11434"
  quote_ws: "ws://127.0.0.1:8081"
  order_grpc: "127.0.0.1:50051"
variables:
  tenant_id: org_local_dev
  llm_model: qwen2.5:14b
  access_token: dev_local_token_123
"##,
    )?;

    write_text(
        &root.join("environments/staging.yaml"),
        r##"schema_version: 1
name: Staging 测试环境
color: "#f59e0b"
network:
  proxy: direct
  insecure_tls: true
  timeout_ms: 30000
services:
  default: "https://httpbin.org"
  ai_gateway: "https://api.openai.com"
  quote_ws: "wss://echo.websocket.events"
  order_grpc: "127.0.0.1:50051"
variables:
  tenant_id: org_staging_01
  llm_model: deepseek-reasoner
  access_token: staging_demo_token
"##,
    )?;

    write_text(
        &root.join("environments/prod.yaml"),
        r##"schema_version: 1
name: Prod 生产环境
color: "#ef4444"
network:
  proxy: system
  insecure_tls: false
  timeout_ms: 30000
services:
  default: "https://api.example.com"
  ai_gateway: "https://llm.example.com"
  quote_ws: "wss://ws.example.com"
  order_grpc: "grpc.example.com:443"
variables:
  tenant_id: org_prod_main
  llm_model: gpt-4.1
"##,
    )?;

    write_text(
        &root.join("environments/.env.local"),
        "# Private local secrets (ignored by Git)\nOPENAI_API_KEY=sk-demo-replace-me\nPOSTGRES_DSN=postgres://readonly:secret@127.0.0.1:5432/orders\n",
    )?;

    write_text(
        &root.join("schemas/CreateOrderReq.schema.yaml"),
        r#"schema_version: 1
name: CreateOrderReq
description: 创建订单通用请求载荷
schema:
  type: object
  required: [sku_id, quantity]
  properties:
    sku_id:
      type: string
      description: 平台商品唯一编码
      example: "SKU_1001"
    quantity:
      type: integer
      minimum: 1
      maximum: 99
      description: 购买数量
      example: 2
    remark:
      type: string
      description: 用户订单备注（选填）
      example: "工作日派送"
"#,
    )?;

    write_text(
        &root.join("schemas/ApiError.schema.yaml"),
        r#"schema_version: 1
name: ApiError
description: 平台统一错误响应结构
schema:
  type: object
  required: [code, message]
  properties:
    code:
      type: string
      description: 业务错误码
      example: "ERR_OUT_OF_STOCK"
    message:
      type: string
      description: 可读错误说明
      example: "商品库存不足"
"#,
    )?;

    write_text(
        &root.join("protos/order/v1/order.proto"),
        r#"syntax = "proto3";

package order.v1;

// 订单核心 gRPC 服务（由 Wiredeck protox 免 protoc 实时解析）
service OrderService {
  // 查询单笔订单详情（Unary）
  rpc GetOrder(GetOrderRequest) returns (OrderReply);
  // 订阅订单状态流式推送（Server Streaming）
  rpc WatchOrder(WatchOrderRequest) returns (stream OrderEvent);
}

message GetOrderRequest {
  // 订单唯一编号
  string order_id = 1;
}

message OrderReply {
  // 订单编号
  string order_id = 1;
  // 当前订单状态
  string status = 2;
  // 金额（单位：分）
  int64 amount_cents = 3;
}

message WatchOrderRequest {
  // 目标订单编号
  string order_id = 1;
  // 是否回放历史状态变更
  bool include_history = 2;
}

message OrderEvent {
  // 订单编号
  string order_id = 1;
  // 状态名称 (paid | shipped | completed)
  string status = 2;
  // 事件描述
  string detail = 3;
}
"#,
    )?;

    write_text(
        &root.join("collections/order/_folder.yaml"),
        r#"schema_version: 1
name: 订单中心
description: 涵盖订单创建、状态推送与 gRPC 流式监听接口
order: 10
service: default
auth:
  auth_type: inherit
headers:
  - name: X-Tenant-Id
    value: "{{tenant_id}}"
    enabled: true
"#,
    )?;

    write_text(
        &root.join("collections/order/create_order.http.yaml"),
        r#"schema_version: 1
kind: http
name: 创建主订单
status: released
tags: [订单中心, 核心链路]
service: default
method: POST
path: "/anything/{{api_version}}/orders"
description: |
  支持普通商品与预售商品下单。
  > 幂等保障：重试相同请求时请务必保持 `Idempotency-Key` 不变。
auth:
  auth_type: inherit
spec:
  headers:
    - name: Idempotency-Key
      type: string
      required: true
      description: 幂等请求唯一标识（推荐 UUID）
      example: "{{$uuid}}"
      value: "{{$uuid}}"
      enabled: true
  query:
    - name: channel
      type: enum
      required: true
      enum: [web, ios, android, h5]
      description: 下单终端渠道
      example: web
      value: web
      enabled: true
    - name: coupon_id
      type: string
      required: false
      description: 可选优惠券 ID，留空则不使用
      example: "CPN_2026"
      value: ""
      enabled: false
  body:
    content_type: application/json
    body_type: json
    schema:
      $ref: "../../schemas/CreateOrderReq.schema.yaml"
    example: |
      {
        "sku_id": "SKU_1001",
        "quantity": 2,
        "remark": "工作日派送"
      }
  responses:
    "200":
      description: 下单成功
      schema:
        type: object
        required: [url, json]
        properties:
          url: { type: string, description: 请求地址回显 }
          json:
            type: object
            properties:
              sku_id: { type: string, description: 下单商品编码 }
              quantity: { type: integer, description: 下单数量 }
    "409":
      description: 库存不足或幂等冲突
      schema:
        $ref: "../../schemas/ApiError.schema.yaml"
pipeline:
  extract:
    - var: last_sku_id
      from: body.jsonpath
      expr: "$.json.sku_id"
  assertions:
    - name: HTTP 状态正常
      expr: "status == 200"
      enabled: true
    - name: 响应耗时低于 3s
      expr: "latency_ms < 3000"
      enabled: true
cases:
  - id: normal_web
    name: "✅ 正常 Web 端下单"
    headers:
      Idempotency-Key: "{{$uuid}}"
    query:
      channel: web
    body: |
      {
        "sku_id": "SKU_1001",
        "quantity": 2,
        "remark": "工作日派送"
      }
  - id: out_of_stock
    name: "❌ 库存不足边界测试"
    headers:
      Idempotency-Key: "{{$uuid}}"
    query:
      channel: ios
    body: |
      {
        "sku_id": "SKU_SOLD_OUT",
        "quantity": 99
      }
    assertions:
      - name: 预期状态码校验
        expr: "status == 409"
        enabled: true
"#,
    )?;

    write_text(
        &root.join("collections/order/order_events.ws.yaml"),
        r#"schema_version: 1
kind: ws
name: 订单状态实时推送
status: released
tags: [订单中心, WebSocket]
service: quote_ws
path: "/"
description: |
  建立 WebSocket 长连接后发送订阅事件；文档定义的 `events.send` 将自动渲染为一键发包预设按钮。
subprotocols: []
heartbeat:
  enabled: true
  interval_ms: 15000
  mode: payload
  payload: '{"op":"ping"}'
spec:
  headers:
    - name: X-Tenant-Id
      type: string
      required: false
      description: 握手租户标识
      example: "{{tenant_id}}"
      value: "{{tenant_id}}"
      enabled: true
  events:
    send:
      - id: subscribe_order
        name: "订阅订单状态"
        format: json
        description: 订阅指定订单的实时履约状态推送
        example: |
          {
            "op": "subscribe",
            "order_id": "ORD_2026_001"
          }
      - id: heartbeat_ping
        name: "业务心跳 Ping"
        format: json
        description: 应用层保活心跳包
        example: '{"op":"ping"}'
    receive:
      - id: order_status_changed
        name: "订单状态变更推送"
        match_expr: '$.event == "order.status_changed"'
        format: json
        description: 当支付完成或发货时服务端主动推送
        example: '{"event":"order.status_changed","order_id":"ORD_2026_001","status":"shipped"}'
"#,
    )?;

    write_text(
        &root.join("collections/order/watch_order.grpc.yaml"),
        r#"schema_version: 1
kind: grpc
name: 监听订单状态流
status: released
tags: [订单中心, gRPC]
service: order_grpc
path: "/order.v1.OrderService/WatchOrder"
description: |
  通过 `protox` + `prost-reflect` 免安装 `protoc` 直接编解码 Protobuf 帧，支持 Unary 与 Server/Client/Bidi Streaming。
schema_source:
  mode: proto_file
  proto_file: "order/v1/order.proto"
rpc:
  service_name: "order.v1.OrderService"
  method_name: "WatchOrder"
  call_type: server_streaming
spec:
  headers:
    - name: authorization
      type: string
      required: false
      description: gRPC Initial Metadata 鉴权令牌
      example: "Bearer {{access_token}}"
      value: "Bearer {{access_token}}"
      enabled: true
  body:
    content_type: application/json
    body_type: json
    example: |
      {
        "order_id": "ORD_2026_001",
        "include_history": true
      }
cases:
  - id: watch_single_order
    name: "监听单笔订单流"
    body: |
      {
        "order_id": "ORD_2026_001",
        "include_history": true
      }
"#,
    )?;

    write_text(
        &root.join("collections/ai/_folder.yaml"),
        r#"schema_version: 1
name: AI Agent 接口
description: 大模型 SSE 流式推理与本地 MCP Server 联调闭环
order: 20
service: ai_gateway
auth:
  auth_type: bearer
  token: "{{OPENAI_API_KEY}}"
"#,
    )?;

    write_text(
        &root.join("collections/ai/agent_chat.aisse.yaml"),
        r#"schema_version: 1
kind: aisse
name: 订单智能客服对话
status: developing
tags: [AI, SSE, MCP联动]
service: ai_gateway
method: POST
path: "/v1/chat/completions"
adapter: openai-chat
description: |
  流式展示大模型 Thinking 思考链、Markdown 增量正文、TTFT/TPS 实时遥测，并可挂载本地 MCP Server 自动完成 `tool_calls` 联调闭环。
auth:
  auth_type: bearer
  token: "{{OPENAI_API_KEY}}"
mcp_mounts:
  - mcp_rel_path: "mcp/order_tools.mcp.yaml"
    execution_mode: confirm
    allowed_tools: [query_order_by_id, refund_order]
spec:
  prompt_variables:
    - name: user_question
      type: string
      required: true
      description: 用户提问内容（自动替换进 messages 模板）
      example: "帮我查一下订单 ORD_2026_001 的最新物流状态"
      value: "帮我查一下订单 ORD_2026_001 的最新物流状态"
      enabled: true
  body_template: |
    {
      "model": "{{llm_model}}",
      "stream": true,
      "temperature": 0.2,
      "messages": [
        { "role": "system", "content": "你是严谨的订单客服助手，优先调用已挂载的工具查询真实订单数据。" },
        { "role": "user", "content": "{{user_question}}" }
      ]
    }
  benchmark_output: |
    已为您查询到订单 `ORD_2026_001`：
    - **当前状态**：已发货（顺丰速运）
    - **订单金额**：¥198.00
pipeline:
  assertions:
    - name: 首字延迟低于 2 秒
      expr: "ttft_ms < 2000"
      enabled: true
cases:
  - id: query_real_order
    name: "🔍 查询指定订单并触发 MCP"
    variables:
      user_question: "帮我查一下订单 ORD_2026_001 的最新物流状态"
"#,
    )?;

    write_text(
        &root.join("mcp/order_tools.mcp.yaml"),
        r#"schema_version: 1
kind: mcp
name: Order Tools MCP
status: released
tags: [MCP, Tools]
description: |
  订单业务本地 MCP Server 配置。即使未启动本地服务，切到「📖 纯文档」模式也能离线查阅已固化的 Tools 入参 Schema 与说明。
transport:
  type: streamable_http
  command: npx
  args: ["-y", "@modelcontextprotocol/server-everything"]
  cwd: "."
  url: "http://127.0.0.1:3001/mcp"
  env:
    NODE_ENV: development
spec:
  required_env:
    - name: POSTGRES_DSN
      type: string
      required: true
      description: 订单测试库只读连接串（请在 environments/.env.local 配置）
      example: "postgres://readonly:secret@127.0.0.1:5432/orders"
      value: "{{POSTGRES_DSN}}"
      enabled: true
  snapshot:
    protocol_version: "2025-03-26"
    synced_at: "2026-12-19T08:00:00Z"
    tools:
      - name: query_order_by_id
        description: 根据订单编号查询订单基础信息与履约状态
        inputSchema:
          type: object
          required: [order_id]
          properties:
            order_id:
              type: string
              description: 订单唯一编号
              example: "ORD_2026_001"
      - name: refund_order
        description: 为指定订单发起测试环境模拟退款
        inputSchema:
          type: object
          required: [order_id, reason]
          properties:
            order_id:
              type: string
              description: 订单唯一编号
            reason:
              type: string
              description: 退款原因
cases:
  - id: query_sample
    name: "查询示例订单"
    body: |
      {
        "order_id": "ORD_2026_001"
      }
"#,
    )?;

    Ok(())
}

fn write_text(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    fs::write(path, content).map_err(|e| format!("write {}: {e}", path.display()))
}

// ---------------------------------------------------------------------------
// Load Project from YAML Directory
// ---------------------------------------------------------------------------

/// Loads a full `ProjectData` from disk, combining SQLite runtime variables and `.env.local`.
static PROJECT_CACHE: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, std::sync::Arc<ProjectData>>>,
> = std::sync::OnceLock::new();

fn project_cache() -> &'static std::sync::Mutex<std::collections::HashMap<PathBuf, std::sync::Arc<ProjectData>>> {
    PROJECT_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn canonical_key(root: &Path) -> PathBuf {
    root.canonicalize().unwrap_or_else(|_| root.to_path_buf())
}

/// Invalidates the in-memory `ProjectData` cache entry for `root`.
pub fn invalidate_project_cache(root: &Path) {
    let key = canonical_key(root);
    if let Ok(mut guard) = project_cache().lock() {
        guard.remove(&key);
        guard.remove(root);
    }
}

/// Clears all cached `ProjectData` entries (e.g. after runtime variable SQLite mutations).
pub fn clear_all_project_caches() {
    if let Ok(mut guard) = project_cache().lock() {
        guard.clear();
    }
}

/// Returns a cached `Arc<ProjectData>` for fast synchronous read-only previews/validations
/// without re-reading hundreds of YAML files from disk, falling back to `load_project` on cache miss.
pub fn get_cached_or_load_project(
    root: &Path,
    requested_env: Option<&str>,
) -> Result<std::sync::Arc<ProjectData>, String> {
    let key = canonical_key(root);
    let cached_opt = project_cache()
        .lock()
        .ok()
        .and_then(|g| g.get(&key).cloned());
    if let Some(cached) = cached_opt {
        let req = requested_env.map(str::trim).filter(|s| !s.is_empty());
        if req.is_none() || req == Some(cached.active_environment.as_str()) {
            return Ok(cached);
        }
        if let Some(env_id) = req {
            let mut adjusted = (*cached).clone();
            adjusted.active_environment = env_id.to_owned();
            adjusted.runtime_vars = storage::with_storage(|db| {
                db.get_runtime_vars(&adjusted.id, env_id)
            })
            .unwrap_or_default();
            return Ok(std::sync::Arc::new(adjusted));
        }
    }
    let loaded = load_project(root, requested_env)?;
    Ok(std::sync::Arc::new(loaded))
}

/// Loads a YAML project directory from disk without recording it to `projects_recent` or polluting
/// the global cache (used for ephemeral dry-run import staging previews).
pub fn load_project_readonly(
    root: &Path,
    requested_env: Option<&str>,
) -> Result<ProjectData, String> {
    load_project_inner(root, requested_env, false)
}

/// Loads a YAML project directory from disk and records it in SQLite `projects_recent`.
pub fn load_project(root: &Path, requested_env: Option<&str>) -> Result<ProjectData, String> {
    let proj = load_project_inner(root, requested_env, true)?;
    let key = canonical_key(root);
    if let Ok(mut guard) = project_cache().lock() {
        guard.insert(key, std::sync::Arc::new(proj.clone()));
    }
    Ok(proj)
}

fn load_project_inner(
    root: &Path,
    requested_env: Option<&str>,
    record_recent: bool,
) -> Result<ProjectData, String> {
    if !root.exists() {
        return Err(format!("Project directory does not exist: {}", root.display()));
    }
    let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let project_id = project_id_for_path(&root_canon);

    let proj_file = root_canon.join("project.yaml");
    let proj_yaml: ProjectYaml = if proj_file.exists() {
        let raw = fs::read_to_string(&proj_file).map_err(|e| e.to_string())?;
        serde_yaml_ng::from_str(&raw).map_err(|e| format!("parse project.yaml: {e}"))?
    } else {
        ProjectYaml {
            schema_version: 1,
            name: root_canon
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Untitled Project".to_owned()),
            default_environment: "local".to_owned(),
            ..ProjectYaml::default()
        }
    };

    // Load environments/*.yaml
    let mut environments = Vec::new();
    let env_dir = root_canon.join("environments");
    if env_dir.is_dir() {
        let mut entries: Vec<_> = fs::read_dir(&env_dir)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) == Some("yaml") {
                let id = p
                    .file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let raw = fs::read_to_string(&p).map_err(|e| e.to_string())?;
                if let Ok(dto) = serde_yaml_ng::from_str::<EnvironmentYaml>(&raw) {
                    environments.push(EnvironmentDoc {
                        id: id.clone(),
                        name: if dto.name.is_empty() { id } else { dto.name },
                        color: if dto.color.is_empty() {
                            "#3b82f6".to_owned()
                        } else {
                            dto.color
                        },
                        network: dto.network,
                        services: dto.services,
                        variables: dto.variables,
                    });
                }
            }
        }
    }
    if environments.is_empty() {
        let mut services = BTreeMap::new();
        services.insert("default".to_owned(), "http://127.0.0.1:8080".to_owned());
        environments.push(EnvironmentDoc {
            id: "local".to_owned(),
            name: "Local".to_owned(),
            color: "#22c55e".to_owned(),
            network: EnvNetworkConfig {
                proxy: "direct".to_owned(),
                insecure_tls: true,
                timeout_ms: 30000,
            },
            services,
            variables: BTreeMap::new(),
        });
    }

    // Load environments/.env.local
    let local_secrets = read_dotenv(&env_dir.join(".env.local"));

    // Determine active environment
    let remembered_env = storage::with_storage(|db| {
        db.get_active_env(&root_canon.to_string_lossy())
    })
    .ok()
    .flatten();
    let active_environment = requested_env
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or(remembered_env)
        .or_else(|| {
            if !proj_yaml.default_environment.is_empty() {
                Some(proj_yaml.default_environment.clone())
            } else {
                None
            }
        })
        .filter(|id| environments.iter().any(|e| e.id == *id))
        .unwrap_or_else(|| environments[0].id.clone());

    // Record project in recent list (unless read-only staging preview) & load SQLite runtime vars
    let runtime_vars = if record_recent {
        storage::with_storage(|db| {
            let _ = db.record_recent_project(
                &project_id,
                &proj_yaml.name,
                &root_canon.to_string_lossy(),
                &active_environment,
            );
            db.get_runtime_vars(&project_id, &active_environment)
        })
        .unwrap_or_default()
    } else {
        BTreeMap::new()
    };

    // Load schemas/*.schema.yaml
    let mut schemas = Vec::new();
    let schemas_dir = root_canon.join("schemas");
    if schemas_dir.is_dir() {
        let mut files = Vec::new();
        collect_files_recursive(&schemas_dir, &mut files, &mut |_| {});
        files.sort();
        for p in files {
            let name_str = p.to_string_lossy();
            if name_str.ends_with(".schema.yaml") || name_str.ends_with(".yaml") {
                if let Ok(raw) = fs::read_to_string(&p) {
                    if let Ok(dto) = serde_yaml_ng::from_str::<SchemaFileYaml>(&raw) {
                        let rel = relative_unix(&root_canon, &p);
                        schemas.push(SchemaDoc {
                            rel_path: rel,
                            name: if dto.name.is_empty() {
                                p.file_stem()
                                    .map(|s| s.to_string_lossy().into_owned())
                                    .unwrap_or_default()
                            } else {
                                dto.name
                            },
                            description: dto.description,
                            schema_json: serde_json::to_string_pretty(&dto.schema)
                                .unwrap_or_else(|_| "{}".to_owned()),
                        });
                    }
                }
            }
        }
    }

    let schema_idx = schema::SchemaIndex::new(&schemas);

    // Load collections/ and mcp/
    let mut folders = Vec::new();
    let mut endpoints = Vec::new();

    for top in ["collections", "mcp"] {
        let dir = root_canon.join(top);
        if !dir.is_dir() {
            continue;
        }
        let mut files = Vec::new();
        // A directory exists independently of its endpoints. Represent unconfigured
        // parents and empty folders in memory without writing metadata on load.
        collect_files_recursive(&dir, &mut files, &mut |path| {
            if !path.join("_folder.yaml").exists() {
                folders.push(FolderDoc {
                    rel_path: relative_unix(&root_canon, path),
                    name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
                    order: 500,
                    auth: AuthConfig { auth_type: "inherit".into(), ..Default::default() },
                    ..Default::default()
                });
            }
        });
        files.sort();
        for p in files {
            let fname = p
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            if fname == "_folder.yaml" {
                if let Ok(raw) = fs::read_to_string(&p) {
                    if let Ok(dto) = serde_yaml_ng::from_str::<FolderFileYaml>(&raw) {
                        let rel_dir = p
                            .parent()
                            .map(|par| relative_unix(&root_canon, par))
                            .unwrap_or_default();
                        folders.push(FolderDoc {
                            rel_path: rel_dir,
                            name: dto.name,
                            description: dto.description,
                            order: dto.order,
                            service: dto.service,
                            path_prefix: dto.path_prefix,
                            auth: dto.auth,
                            headers: simple_params_to_kv(dto.headers),
                            query: simple_params_to_kv(dto.query),
                            pipeline: pipeline_yaml_to_spec(dto.pipeline),
                        });
                    }
                }
            } else if fname.ends_with(".http.yaml")
                || fname.ends_with(".ws.yaml")
                || fname.ends_with(".aisse.yaml")
                || fname.ends_with(".mcp.yaml")
                || fname.ends_with(".grpc.yaml")
            {
                if let Ok(raw) = fs::read_to_string(&p) {
                    if let Ok(dto) = serde_yaml_ng::from_str::<EndpointFileYaml>(&raw) {
                        let rel = relative_unix(&root_canon, &p);
                        let folder_path = p
                            .parent()
                            .map(|par| relative_unix(&root_canon, par))
                            .unwrap_or_default();
                        endpoints.push(yaml_to_endpoint(dto, rel, folder_path, &schema_idx));
                    }
                }
            }
        }
    }

    folders.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.rel_path.cmp(&b.rel_path)));

    let mut project = ProjectData {
        id: project_id,
        name: proj_yaml.name,
        version: if proj_yaml.version.trim().is_empty() {
            "1.0.0".to_owned()
        } else {
            proj_yaml.version
        },
        root_path: root_canon.to_string_lossy().into_owned(),
        description: proj_yaml.description,
        default_environment: proj_yaml.default_environment,
        active_environment: active_environment.clone(),
        auth: proj_yaml.auth,
        headers: simple_params_to_kv(proj_yaml.headers),
        query: simple_params_to_kv(proj_yaml.query),
        globals: proj_yaml.globals,
        pipeline: pipeline_yaml_to_spec(proj_yaml.pipeline),
        proto_dirs: if proj_yaml.protos.include_dirs.is_empty() {
            vec!["./protos".to_owned()]
        } else {
            proj_yaml.protos.include_dirs
        },
        environments,
        local_secrets,
        runtime_vars,
        resolved_variables: Vec::new(),
        schemas,
        folders,
        endpoints,
    };

    let (_, resolved_list) = resolve_variables(&project, &active_environment, &BTreeMap::new());
    project.resolved_variables = resolved_list;
    Ok(project)
}

fn collect_files_recursive(dir: &Path, out: &mut Vec<PathBuf>, on_dir: &mut impl FnMut(&Path)) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.filter_map(Result::ok) {
            let p = entry.path();
            if p.is_dir() && !p.is_symlink() {
                on_dir(&p);
                collect_files_recursive(&p, out, on_dir);
            } else if p.is_file() {
                out.push(p);
            }
        }
    }
}

fn relative_unix(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn read_dotenv(path: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(path) else {
        return map;
    };
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let val = v
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_owned();
            if !key.is_empty() {
                map.insert(key.to_owned(), val);
            }
        }
    }
    map
}

fn write_dotenv(path: &Path, secrets: &BTreeMap<String, String>) -> Result<(), String> {
    let mut out = String::from("# Private local secrets (ignored by Git)\n");
    for (k, v) in secrets {
        if !k.trim().is_empty() {
            out.push_str(&format!("{k}={v}\n"));
        }
    }
    write_text(path, &out)
}

fn spec_param_to_kv(p: SpecParamYaml) -> KvParam {
    let val = if !p.value.is_empty() {
        p.value
    } else {
        p.example.clone()
    };
    KvParam {
        key: p.name,
        value: val,
        enabled: p.enabled,
        param_type: if p.param_type.is_empty() {
            "string".to_owned()
        } else {
            p.param_type
        },
        required: p.required,
        description: p.description,
        example: p.example,
        enum_values: p.enum_values,
    }
}

fn kv_to_spec_param(k: &KvParam) -> SpecParamYaml {
    SpecParamYaml {
        name: k.key.clone(),
        param_type: if k.param_type.is_empty() {
            "string".to_owned()
        } else {
            k.param_type.clone()
        },
        required: k.required,
        description: k.description.clone(),
        example: if k.example.is_empty() {
            k.value.clone()
        } else {
            k.example.clone()
        },
        enum_values: k.enum_values.clone(),
        enabled: k.enabled,
        value: k.value.clone(),
    }
}

fn yaml_to_endpoint(
    dto: EndpointFileYaml,
    rel_path: String,
    folder_path: String,
    schema_idx: &schema::SchemaIndex,
) -> EndpointDoc {
    let headers: Vec<KvParam> = dto.spec.headers.into_iter().map(spec_param_to_kv).collect();
    let mut path_params: Vec<KvParam> = dto.spec.path.into_iter().map(spec_param_to_kv).collect();
    if matches!(dto.kind, ProtocolKind::Http | ProtocolKind::Ws) {
        crate::env::sync_path_params_from_path(&dto.path, &mut path_params);
    }
    let query_source = if dto.kind == ProtocolKind::Aisse && !dto.spec.prompt_variables.is_empty() {
        dto.spec.prompt_variables
    } else {
        dto.spec.query
    };
    let query: Vec<KvParam> = query_source.into_iter().map(spec_param_to_kv).collect();

    let mut source_schemas = BTreeMap::new();
    let (body_type, body, body_schema_ref, body_schema_json) =
        if dto.kind == ProtocolKind::Aisse && !dto.spec.body_template.is_empty() {
            (
                "json".to_owned(),
                dto.spec.body_template.clone(),
                String::new(),
                String::new(),
            )
        } else if let Some(b) = dto.spec.body {
            let btype = if !b.body_type.is_empty() {
                b.body_type.to_ascii_lowercase()
            } else {
                crate::engine::body::kind_for_media_type(&b.content_type).to_owned()
            };
            let (sref, sjson) = match b.schema {
                Some(v) => {
                    let r = v
                        .get("$ref")
                        .and_then(JsonValue::as_str)
                        .unwrap_or("")
                        .to_owned();
                    let resolved = schema::deref_schema_indexed(&v, schema_idx, 0);
                    if resolved != v {
                        source_schemas.insert("body".to_owned(), v.to_string());
                    }
                    (
                        r,
                        serde_json::to_string_pretty(&resolved).unwrap_or_default(),
                    )
                }
                None => (String::new(), String::new()),
            };
            (btype, b.example, sref, sjson)
        } else {
            ("json".to_owned(), String::new(), String::new(), String::new())
        };

    let mut response_schemas = BTreeMap::new();
    for (code, resp) in dto.spec.responses {
        if let Some(s) = resp.schema {
            let resolved = schema::deref_schema_indexed(&s, schema_idx, 0);
            if resolved != s {
                source_schemas.insert(code.clone(), s.to_string());
            }
            if let Ok(pretty) = serde_json::to_string_pretty(&resolved) {
                response_schemas.insert(code, pretty);
            }
        }
    }

    let mut ws_events = Vec::new();
    if let Some(ev) = dto.spec.events {
        for item in ev.send {
            ws_events.push(WsEventSpec {
                id: item.id,
                name: item.name,
                direction: "send".to_owned(),
                match_expr: item.match_expr,
                format: if item.format.is_empty() {
                    "json".to_owned()
                } else {
                    item.format
                },
                description: item.description,
                schema_json: item
                    .schema
                    .and_then(|s| serde_json::to_string_pretty(&s).ok())
                    .unwrap_or_default(),
                example: item.example,
            });
        }
        for item in ev.receive {
            ws_events.push(WsEventSpec {
                id: item.id,
                name: item.name,
                direction: "receive".to_owned(),
                match_expr: item.match_expr,
                format: if item.format.is_empty() {
                    "json".to_owned()
                } else {
                    item.format
                },
                description: item.description,
                schema_json: item
                    .schema
                    .and_then(|s| serde_json::to_string_pretty(&s).ok())
                    .unwrap_or_default(),
                example: item.example,
            });
        }
    }

    let (ws_heartbeat_ms, ws_heartbeat_payload) = match dto.heartbeat {
        Some(hb) if hb.enabled => (hb.interval_ms, hb.payload),
        _ => (0, String::new()),
    };

    let (mcp_transport_type, mcp_command, mcp_args, mcp_cwd, mcp_url, mcp_env) =
        match dto.transport {
            Some(t) => (
                t.transport_type,
                t.command,
                t.args,
                t.cwd,
                t.url,
                t.env,
            ),
            None => (
                "streamable_http".to_owned(),
                String::new(),
                Vec::new(),
                String::new(),
                String::new(),
                BTreeMap::new(),
            ),
        };

    let mcp_required_env: Vec<KvParam> = dto
        .spec
        .required_env
        .into_iter()
        .map(spec_param_to_kv)
        .collect();
    let mcp_tools_snapshot: Vec<McpToolSnapshot> = dto
        .spec
        .snapshot
        .map(|snap| {
            snap.tools
                .into_iter()
                .map(|t| McpToolSnapshot {
                    name: t.name,
                    description: t.description,
                    input_schema_json: serde_json::to_string_pretty(&t.input_schema)
                        .unwrap_or_else(|_| "{}".to_owned()),
                })
                .collect()
        })
        .unwrap_or_default();

    let (grpc_schema_mode, grpc_proto_file) = match dto.schema_source {
        Some(s) => (s.mode, s.proto_file),
        None => ("proto_file".to_owned(), String::new()),
    };
    let (grpc_service, grpc_method, grpc_call_type) = match dto.rpc {
        Some(r) => (r.service_name, r.method_name, r.call_type),
        None => (String::new(), String::new(), "unary".to_owned()),
    };

    let pipeline = pipeline_yaml_to_spec(dto.pipeline);

    let cases: Vec<SavedCase> = dto
        .cases
        .into_iter()
        .map(|c| SavedCase {
            id: c.id,
            name: c.name,
            path_params: c
                .path
                .into_iter()
                .map(|(k, v)| KvParam::simple(k, v))
                .collect(),
            headers: c
                .headers
                .into_iter()
                .map(|(k, v)| KvParam::simple(k, v))
                .collect(),
            query: c
                .query
                .into_iter()
                .map(|(k, v)| KvParam::simple(k, v))
                .collect(),
            body_type: c.body_type.to_ascii_lowercase(),
            body: c.body,
            variables: c.variables,
            assertions: c.assertions,
        })
        .collect();

    EndpointDoc {
        rel_path,
        folder_path,
        kind: dto.kind,
        name: dto.name,
        status: dto.status,
        tags: dto.tags,
        service: dto.service,
        method: if dto.method.is_empty() {
            match dto.kind {
                ProtocolKind::Http => "GET".to_owned(),
                ProtocolKind::Aisse => "POST".to_owned(),
                ProtocolKind::Ws => "WS".to_owned(),
                ProtocolKind::Mcp => "MCP".to_owned(),
                ProtocolKind::Grpc => "GRPC".to_owned(),
            }
        } else {
            dto.method
        },
        path: dto.path,
        description: dto.description,
        auth: dto.auth,
        headers,
        path_params,
        query,
        body_type,
        body,
        body_schema_ref,
        body_schema_json,
        response_schemas,
        source_schemas,
        pipeline,
        cases,
        ws_subprotocols: dto.subprotocols,
        ws_heartbeat_ms,
        ws_heartbeat_payload,
        ws_events,
        ai_adapter: if dto.adapter.is_empty() {
            "openai-chat".to_owned()
        } else {
            dto.adapter
        },
        ai_mcp_mounts: dto.mcp_mounts,
        ai_benchmark_output: dto.spec.benchmark_output,
        mcp_transport_type,
        mcp_command,
        mcp_args,
        mcp_cwd,
        mcp_url,
        mcp_env,
        mcp_required_env,
        mcp_tools_snapshot,
        grpc_schema_mode,
        grpc_proto_file,
        grpc_service,
        grpc_method,
        grpc_call_type,
    }
}

/// Converts an `EndpointDoc` back into the clean YAML DTO for writing to disk.
fn endpoint_to_yaml(doc: &EndpointDoc) -> EndpointFileYaml {
    let mut spec = EndpointSpecYaml {
        headers: doc.headers.iter().map(kv_to_spec_param).collect(),
        benchmark_output: doc.ai_benchmark_output.clone(),
        ..EndpointSpecYaml::default()
    };

    if doc.kind == ProtocolKind::Aisse {
        spec.prompt_variables = doc.query.iter().map(kv_to_spec_param).collect();
        spec.body_template = doc.body.clone();
    } else {
        spec.path = doc
            .path_params
            .iter()
            .filter(|p| !p.key.trim().is_empty())
            .map(kv_to_spec_param)
            .collect();
        spec.query = doc.query.iter().map(kv_to_spec_param).collect();
        if !doc.body.is_empty()
            || (doc.kind == ProtocolKind::Http && !matches!(doc.body_type.as_str(), "" | "json"))
            || !doc.body_schema_ref.is_empty()
            || !doc.body_schema_json.is_empty()
        {
            let schema_val = if !doc.body_schema_ref.is_empty() {
                Some(serde_json::json!({ "$ref": doc.body_schema_ref }))
            } else if !doc.body_schema_json.trim().is_empty() {
                serde_json::from_str::<JsonValue>(&doc.body_schema_json).ok()
            } else {
                None
            };
            spec.body = Some(SpecBodyYaml {
                content_type: crate::engine::body::media_type(&doc.body_type).to_owned(),
                body_type: doc.body_type.clone(),
                schema: schema_val,
                example: doc.body.clone(),
            });
        }
    }

    for (code, sjson) in &doc.response_schemas {
        let parsed = serde_json::from_str::<JsonValue>(sjson).ok();
        spec.responses.insert(
            code.clone(),
            SpecResponseYaml {
                description: format!("HTTP {code}"),
                schema: parsed,
            },
        );
    }

    if doc.kind == ProtocolKind::Ws && !doc.ws_events.is_empty() {
        let mut send = Vec::new();
        let mut receive = Vec::new();
        for ev in &doc.ws_events {
            let item = WsEventItemYaml {
                id: ev.id.clone(),
                name: ev.name.clone(),
                match_expr: ev.match_expr.clone(),
                format: ev.format.clone(),
                description: ev.description.clone(),
                schema: serde_json::from_str(&ev.schema_json).ok(),
                example: ev.example.clone(),
            };
            if ev.direction == "receive" {
                receive.push(item);
            } else {
                send.push(item);
            }
        }
        spec.events = Some(WsEventsYaml { send, receive });
    }

    if doc.kind == ProtocolKind::Mcp {
        spec.required_env = doc.mcp_required_env.iter().map(kv_to_spec_param).collect();
        if !doc.mcp_tools_snapshot.is_empty() {
            spec.snapshot = Some(McpSnapshotYaml {
                protocol_version: "2025-03-26".to_owned(),
                synced_at: format!("{}", storage::now_ms()),
                tools: doc
                    .mcp_tools_snapshot
                    .iter()
                    .map(|t| McpToolYaml {
                        name: t.name.clone(),
                        description: t.description.clone(),
                        input_schema: serde_json::from_str(&t.input_schema_json)
                            .unwrap_or_else(|_| serde_json::json!({})),
                    })
                    .collect(),
            });
        }
    }

    let heartbeat = if doc.kind == ProtocolKind::Ws && doc.ws_heartbeat_ms > 0 {
        Some(WsHeartbeatYaml {
            enabled: true,
            interval_ms: doc.ws_heartbeat_ms,
            mode: if doc.ws_heartbeat_payload.is_empty() {
                "ping_frame".to_owned()
            } else {
                "payload".to_owned()
            },
            payload: doc.ws_heartbeat_payload.clone(),
        })
    } else {
        None
    };

    let transport = if doc.kind == ProtocolKind::Mcp {
        Some(McpTransportYaml {
            transport_type: doc.mcp_transport_type.clone(),
            command: doc.mcp_command.clone(),
            args: doc.mcp_args.clone(),
            cwd: doc.mcp_cwd.clone(),
            url: doc.mcp_url.clone(),
            env: doc.mcp_env.clone(),
        })
    } else {
        None
    };

    let (schema_source, rpc) = if doc.kind == ProtocolKind::Grpc {
        (
            Some(GrpcSchemaSourceYaml {
                mode: doc.grpc_schema_mode.clone(),
                proto_file: if doc.grpc_schema_mode == "reflection" {
                    String::new()
                } else {
                    doc.grpc_proto_file.clone()
                },
            }),
            Some(GrpcRpcYaml {
                service_name: doc.grpc_service.clone(),
                method_name: doc.grpc_method.clone(),
                call_type: doc.grpc_call_type.clone(),
            }),
        )
    } else {
        (None, None)
    };

    let pipeline = pipeline_spec_to_yaml(&doc.pipeline);

    let cases: Vec<CaseYaml> = doc
        .cases
        .iter()
        .map(|c| CaseYaml {
            id: c.id.clone(),
            name: c.name.clone(),
            path: c
                .path_params
                .iter()
                .filter(|p| !p.key.trim().is_empty())
                .map(|p| (p.key.clone(), p.value.clone()))
                .collect(),
            headers: c
                .headers
                .iter()
                .map(|h| (h.key.clone(), h.value.clone()))
                .collect(),
            query: c
                .query
                .iter()
                .map(|q| (q.key.clone(), q.value.clone()))
                .collect(),
            body_type: c.body_type.clone(),
            body: c.body.clone(),
            variables: c.variables.clone(),
            assertions: c.assertions.clone(),
        })
        .collect();

    EndpointFileYaml {
        schema_version: 1,
        kind: doc.kind,
        name: doc.name.clone(),
        status: doc.status,
        tags: doc.tags.clone(),
        service: doc.service.clone(),
        method: doc.method.clone(),
        path: doc.path.clone(),
        description: doc.description.clone(),
        auth: doc.auth.clone(),
        adapter: if doc.kind == ProtocolKind::Aisse {
            doc.ai_adapter.clone()
        } else {
            String::new()
        },
        mcp_mounts: doc.ai_mcp_mounts.clone(),
        subprotocols: doc.ws_subprotocols.clone(),
        heartbeat,
        transport,
        schema_source,
        rpc,
        spec,
        pipeline,
        cases,
    }
}

/// Renders an `EndpointDoc` as YAML text.
pub fn serialize_endpoint_yaml(doc: &EndpointDoc) -> Result<String, String> {
    let dto = endpoint_to_yaml(doc);
    serde_yaml_ng::to_string(&dto).map_err(|e| format!("serialize yaml: {e}"))
}

/// Previews the exact YAML diff before writing a Spec Sync update to disk.
pub fn preview_spec_sync(root: &Path, endpoint: &EndpointDoc) -> Result<SpecDiffPreview, String> {
    let target = root.join(&endpoint.rel_path);
    let old_yaml = if target.exists() {
        fs::read_to_string(&target).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    let new_yaml = serialize_endpoint_yaml(endpoint)?;
    Ok(SpecDiffPreview { old_yaml, new_yaml })
}

/// Saves full endpoint Spec + metadata to YAML on disk.
pub fn save_endpoint_spec(root: &Path, endpoint: &EndpointDoc) -> Result<String, String> {
    let rel = if endpoint.rel_path.is_empty() {
        default_rel_path_for(endpoint)
    } else {
        endpoint.rel_path.clone()
    };
    let yaml = serialize_endpoint_yaml(endpoint)?;
    write_text(&root.join(&rel), &yaml)?;
    invalidate_project_cache(root);
    Ok(rel)
}

/// Saves ONLY the `cases:` list of an existing endpoint YAML on disk,
/// preserving the on-disk `spec:` untouched!
pub fn save_endpoint_case(
    root: &Path,
    rel_path: &str,
    case: &SavedCase,
) -> Result<(), String> {
    let path = root.join(rel_path);
    if !path.exists() {
        return Err(format!("Endpoint file does not exist: {}", path.display()));
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut dto: EndpointFileYaml =
        serde_yaml_ng::from_str(&raw).map_err(|e| format!("parse {}: {e}", path.display()))?;

    let case_yaml = CaseYaml {
        id: case.id.clone(),
        name: case.name.clone(),
        path: case
            .path_params
            .iter()
            .filter(|p| !p.key.trim().is_empty())
            .map(|p| (p.key.clone(), p.value.clone()))
            .collect(),
        headers: case
            .headers
            .iter()
            .filter(|h| !h.key.trim().is_empty())
            .map(|h| (h.key.clone(), h.value.clone()))
            .collect(),
        query: case
            .query
            .iter()
            .filter(|q| !q.key.trim().is_empty())
            .map(|q| (q.key.clone(), q.value.clone()))
            .collect(),
        body_type: case.body_type.clone(),
        body: case.body.clone(),
        variables: case.variables.clone(),
        assertions: case.assertions.clone(),
    };

    if let Some(existing) = dto.cases.iter_mut().find(|c| c.id == case.id) {
        *existing = case_yaml;
    } else {
        dto.cases.push(case_yaml);
    }

    let updated = serde_yaml_ng::to_string(&dto).map_err(|e| e.to_string())?;
    let res = write_text(&path, &updated);
    invalidate_project_cache(root);
    res
}

/// Deletes an endpoint file from disk.
pub fn delete_endpoint(root: &Path, rel_path: &str) -> Result<(), String> {
    let target = root.join(rel_path);
    if target.exists() {
        fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    invalidate_project_cache(root);
    Ok(())
}

/// Preserves safe single-segment environment IDs (`A-Za-z0-9_-`) verbatim so hyphenated or mixed-case
/// environment files update in place, falling back to `sanitize_slug` for unsafe characters.
fn sanitize_env_file_stem(id: &str) -> String {
    let trimmed = id.trim();
    if !trimmed.is_empty()
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        trimmed.to_owned()
    } else {
        sanitize_slug(id)
    }
}

/// Saves an environment file (`environments/<id>.yaml`).
pub fn save_environment(root: &Path, env: &EnvironmentDoc) -> Result<(), String> {
    let slug = sanitize_env_file_stem(&env.id);
    let dto = EnvironmentYaml {
        schema_version: 1,
        name: env.name.clone(),
        color: env.color.clone(),
        network: env.network.clone(),
        services: env.services.clone(),
        variables: env.variables.clone(),
    };
    let yaml = serde_yaml_ng::to_string(&dto).map_err(|e| e.to_string())?;
    let res = write_text(&root.join("environments").join(format!("{slug}.yaml")), &yaml);
    invalidate_project_cache(root);
    res
}

/// Loads private local secrets from `environments/.env.local`.
pub fn load_local_secrets(root: &Path) -> BTreeMap<String, String> {
    read_dotenv(&root.join("environments/.env.local"))
}

/// Saves `environments/.env.local` and guarantees `.gitignore` excludes it.
pub fn save_local_secrets(root: &Path, secrets: &BTreeMap<String, String>) -> Result<(), String> {
    let gitignore = root.join(".gitignore");
    let existing = fs::read_to_string(&gitignore).unwrap_or_default();
    if !existing.contains("environments/.env.local") {
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        next.push_str("environments/.env.local\n");
        let _ = write_text(&gitignore, &next);
    }
    let res = write_dotenv(&root.join("environments/.env.local"), secrets);
    invalidate_project_cache(root);
    res
}

fn build_project_yaml(doc: &ProjectSettingsDoc) -> ProjectYaml {
    let globals: BTreeMap<String, String> = doc
        .globals
        .iter()
        .filter(|(k, _)| !k.trim().is_empty())
        .map(|(k, v)| (k.trim().to_owned(), v.clone()))
        .collect();
    let include_dirs: Vec<String> = doc
        .proto_dirs
        .iter()
        .map(|d| d.trim().to_owned())
        .filter(|d| !d.is_empty())
        .collect();
    ProjectYaml {
        schema_version: 1,
        name: doc.name.trim().to_owned(),
        version: doc.version.trim().to_owned(),
        description: doc.description.clone(),
        default_environment: doc.default_environment.trim().to_owned(),
        auth: if doc.auth.auth_type.trim().is_empty() {
            AuthConfig {
                auth_type: "none".to_owned(),
                ..AuthConfig::default()
            }
        } else {
            doc.auth.clone()
        },
        headers: kv_to_simple_params(&doc.headers),
        query: kv_to_simple_params(&doc.query),
        globals,
        pipeline: pipeline_spec_to_yaml(&doc.pipeline),
        protos: ProtosConfigYaml {
            include_dirs: if include_dirs.is_empty() {
                vec!["./protos".to_owned()]
            } else {
                include_dirs
            },
        },
    }
}

fn build_folder_yaml(folder: &FolderDoc) -> FolderFileYaml {
    let rel = folder.rel_path.trim_matches('/');
    FolderFileYaml {
        schema_version: 1,
        name: if folder.name.trim().is_empty() {
            rel.rsplit('/').next().unwrap_or(rel).to_owned()
        } else {
            folder.name.trim().to_owned()
        },
        description: folder.description.clone(),
        order: folder.order,
        service: folder.service.trim().to_owned(),
        path_prefix: folder.path_prefix.trim().to_owned(),
        auth: if folder.auth.auth_type.trim().is_empty() {
            AuthConfig {
                auth_type: "inherit".to_owned(),
                ..AuthConfig::default()
            }
        } else {
            folder.auth.clone()
        },
        headers: kv_to_simple_params(&folder.headers),
        query: kv_to_simple_params(&folder.query),
        pipeline: pipeline_spec_to_yaml(&folder.pipeline),
    }
}

fn validate_folder_rel_path(rel_path: &str, require_collections_child: bool) -> Result<String, String> {
    let rel = rel_path.trim().trim_matches('/').replace('\\', "/");
    if rel.is_empty() {
        return Err("Folder rel_path cannot be empty".to_owned());
    }
    if rel.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
        return Err(format!("Invalid folder path `{rel_path}`"));
    }
    if require_collections_child {
        if !rel.starts_with("collections/") {
            return Err(format!("Only subfolders under `collections/` can be deleted (`{rel}`)"));
        }
    } else if rel != "collections"
        && !rel.starts_with("collections/")
        && rel != "mcp"
        && !rel.starts_with("mcp/")
    {
        return Err(format!("Folder path must live under `collections/` or `mcp/`: `{rel}`"));
    }
    Ok(rel)
}

/// Renders the exact `project.yaml` string for live preview.
pub fn project_settings_to_yaml_string(doc: &ProjectSettingsDoc) -> Result<String, String> {
    let dto = build_project_yaml(doc);
    serde_yaml_ng::to_string(&dto).map_err(|e| e.to_string())
}

/// Renders the exact `_folder.yaml` string for live preview.
pub fn folder_doc_to_yaml_string(folder: &FolderDoc) -> Result<String, String> {
    let dto = build_folder_yaml(folder);
    serde_yaml_ng::to_string(&dto).map_err(|e| e.to_string())
}

/// Persists editable project settings into `project.yaml`.
pub fn save_project_settings(root: &Path, doc: &ProjectSettingsDoc) -> Result<(), String> {
    if doc.name.trim().is_empty() {
        return Err(crate::i18n::tr("项目名称不能为空", "Project name cannot be empty").to_owned());
    }
    let yaml = project_settings_to_yaml_string(doc)?;
    let res = write_text(&root.join("project.yaml"), &yaml);
    invalidate_project_cache(root);
    res
}

/// Saves a folder metadata document (`<folder_rel_path>/_folder.yaml`).
pub fn save_folder_doc(root: &Path, folder: &FolderDoc) -> Result<String, String> {
    let rel = validate_folder_rel_path(&folder.rel_path, false)?;
    let yaml = folder_doc_to_yaml_string(folder)?;
    let target = format!("{rel}/_folder.yaml");
    write_text(&root.join(&target), &yaml)?;
    invalidate_project_cache(root);
    Ok(target)
}

/// Creates a new root or nested folder under `collections/` with an initial `_folder.yaml`.
pub fn create_folder(
    root: &Path,
    parent_folder: &str,
    name: &str,
    slug: &str,
) -> Result<String, String> {
    let raw_parent = parent_folder.trim().trim_matches('/').replace('\\', "/");
    let parent = if raw_parent.is_empty() || raw_parent == "collections" {
        "collections".to_owned()
    } else {
        let valid = validate_folder_rel_path(&raw_parent, false)?;
        if !valid.starts_with("collections") {
            return Err(crate::i18n::tr(
                "只能在 `collections/` 目录下创建接口目录",
                "Folders can only be created under `collections/`",
            )
            .to_owned());
        }
        valid
    };

    let raw_slug = slug.trim();
    if raw_slug.contains('/') || raw_slug.contains('\\') || raw_slug.contains("..") {
        return Err(crate::i18n::tr(
            "目录标识不能包含斜杠或路径跳转符号",
            "Folder slug cannot contain slashes or path traversal segments",
        )
        .to_owned());
    }
    let clean_slug = sanitize_slug(if raw_slug.is_empty() { name } else { raw_slug });
    let rel_path = format!("{parent}/{clean_slug}");
    if root.join(&rel_path).try_exists().map_err(|e| e.to_string())? {
        return Err(if crate::i18n::is_english() {
            format!("Folder `{rel_path}` already exists; please choose a different slug")
        } else {
            format!("目录 `{rel_path}` 已存在，请更换英文标识")
        });
    }

    let display_name = if name.trim().is_empty() {
        clean_slug.clone()
    } else {
        name.trim().to_owned()
    };
    let doc = FolderDoc {
        rel_path: rel_path.clone(),
        name: display_name,
        auth: AuthConfig {
            auth_type: "inherit".to_owned(),
            ..AuthConfig::default()
        },
        ..FolderDoc::default()
    };
    save_folder_doc(root, &doc)?;
    Ok(rel_path)
}

/// Deletes a folder directory tree under `collections/<...>`.
pub fn delete_folder(root: &Path, folder_rel_path: &str) -> Result<(), String> {
    delete_folders(root, &[folder_rel_path.to_owned()], "").map(|_| ())
}

/// Non-destructively merges variables into `project.yaml`'s `globals` map.
pub fn merge_project_globals(
    root: &Path,
    new_globals: &BTreeMap<String, String>,
) -> Result<(), String> {
    if new_globals.is_empty() {
        return Ok(());
    }
    let proj_path = root.join("project.yaml");
    if !proj_path.exists() {
        return Ok(());
    }
    let raw = fs::read_to_string(&proj_path).map_err(|e| e.to_string())?;
    let mut dto: ProjectYaml =
        serde_yaml_ng::from_str(&raw).map_err(|e| format!("parse project.yaml: {e}"))?;
    for (k, v) in new_globals {
        dto.globals.entry(k.clone()).or_insert_with(|| v.clone());
    }
    let updated = serde_yaml_ng::to_string(&dto).map_err(|e| e.to_string())?;
    let res = write_text(&proj_path, &updated);
    invalidate_project_cache(root);
    res
}

/// Computes a fast metadata fingerprint (`count:bytes:max_mtime_ns`) for external Git/disk hot-reload.
pub fn compute_project_fingerprint(root: &Path) -> Result<String, String> {
    let mut file_count: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut max_mtime_ns: u128 = 0;

    fn visit(
        path: &Path,
        file_count: &mut u64,
        total_bytes: &mut u64,
        max_mtime_ns: &mut u128,
    ) {
        let Ok(meta) = fs::symlink_metadata(path) else {
            return;
        };
        if meta.is_file() || meta.is_dir() {
            *file_count += 1;
            *total_bytes += meta.len();
            if let Ok(modified) = meta.modified() {
                if let Ok(dur) = modified.duration_since(std::time::UNIX_EPOCH) {
                    let ns = dur.as_nanos();
                    if ns > *max_mtime_ns {
                        *max_mtime_ns = ns;
                    }
                }
            }
        }
        if meta.is_dir() {
            let Ok(entries) = fs::read_dir(path) else {
                return;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if matches!(
                    name_str.as_ref(),
                    ".git" | "target" | ".nsh" | "exports" | "node_modules"
                ) {
                    continue;
                }
                visit(&entry.path(), file_count, total_bytes, max_mtime_ns);
            }
        }
    }

    for sub in [
        "project.yaml",
        "environments",
        "schemas",
        "protos",
        "mcp",
        "collections",
    ] {
        visit(
            &root.join(sub),
            &mut file_count,
            &mut total_bytes,
            &mut max_mtime_ns,
        );
    }

    Ok(format!("{file_count}:{total_bytes}:{max_mtime_ns}"))
}

/// Writes exported content (Markdown / OpenAPI 3.1 / HTML) to disk and returns the written path.
pub fn write_export_file(root: &Path, target_path: &str, content: &str) -> Result<String, String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty() {
        return Err("Export target path cannot be empty".to_owned());
    }
    let candidate = Path::new(trimmed);
    let dest = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        root.join(trimmed)
    };
    write_text(&dest, content)?;
    let canon = dest.canonicalize().unwrap_or(dest);
    Ok(canon.to_string_lossy().to_string())
}

/// Promotes a temporary Scratchpad request into a Git-tracked project YAML file.
pub fn archive_scratchpad_endpoint(
    root: &Path,
    folder_path: &str,
    slug: &str,
    mut endpoint: EndpointDoc,
) -> Result<String, String> {
    let ext = match endpoint.kind {
        ProtocolKind::Http => "http.yaml",
        ProtocolKind::Ws => "ws.yaml",
        ProtocolKind::Aisse => "aisse.yaml",
        ProtocolKind::Mcp => "mcp.yaml",
        ProtocolKind::Grpc => "grpc.yaml",
    };
    let clean_folder = if endpoint.kind == ProtocolKind::Mcp {
        "mcp".to_owned()
    } else {
        let f = folder_path.trim().trim_matches('/');
        if f.is_empty() {
            "collections/general".to_owned()
        } else if f.starts_with("collections/") || f == "collections" {
            f.to_owned()
        } else {
            format!("collections/{f}")
        }
    };
    let clean_slug = sanitize_slug(if slug.trim().is_empty() {
        &endpoint.name
    } else {
        slug
    });
    let rel_path = format!("{clean_folder}/{clean_slug}.{ext}");
    endpoint.folder_path = clean_folder.clone();
    endpoint.rel_path = rel_path.clone();

    if clean_folder.starts_with("collections/") && !root.join(&clean_folder).join("_folder.yaml").exists() {
        let folder_name = clean_folder.rsplit('/').next().unwrap_or("general").to_owned();
        let _ = save_folder_doc(
            root,
            &FolderDoc {
                rel_path: clean_folder,
                name: folder_name,
                ..FolderDoc::default()
            },
        );
    }

    save_endpoint_spec(root, &endpoint)?;
    Ok(rel_path)
}

/// Saves a shared schema file (`schemas/<name>.schema.yaml`).
pub fn save_schema(root: &Path, schema_doc: &SchemaDoc) -> Result<String, String> {
    let rel = if schema_doc.rel_path.is_empty() {
        format!("schemas/{}.schema.yaml", sanitize_slug(&schema_doc.name))
    } else {
        schema_doc.rel_path.clone()
    };
    let parsed: JsonValue =
        serde_json::from_str(&schema_doc.schema_json).map_err(|e| format!("Invalid schema JSON: {e}"))?;
    let dto = SchemaFileYaml {
        schema_version: 1,
        name: schema_doc.name.clone(),
        description: schema_doc.description.clone(),
        schema: parsed,
    };
    let yaml = serde_yaml_ng::to_string(&dto).map_err(|e| e.to_string())?;
    if schema_doc.rel_path.is_empty() {
        // Two distinct model names can normalize to the same filename.
        use std::io::Write;
        fs::create_dir_all(root.join("schemas")).map_err(|e| e.to_string())?;
        let mut file = fs::File::create_new(root.join(&rel)).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                if crate::i18n::is_english() {
                    format!("Schema file {rel} already exists; please choose another name")
                } else {
                    format!("模型文件 {rel} 已存在，请更换名称")
                }
            } else {
                e.to_string()
            }
        })?;
        file.write_all(yaml.as_bytes()).map_err(|e| e.to_string())?;
    } else {
        write_text(&root.join(&rel), &yaml)?;
    }
    invalidate_project_cache(root);
    Ok(rel)
}

/// Creates a new empty project directory with starter YAML files.
pub fn create_new_project(root: &Path, name: &str) -> Result<ProjectData, String> {
    fs::create_dir_all(root.join("environments")).map_err(|e| e.to_string())?;
    fs::create_dir_all(root.join("collections/general")).map_err(|e| e.to_string())?;
    fs::create_dir_all(root.join("schemas")).map_err(|e| e.to_string())?;
    fs::create_dir_all(root.join("mcp")).map_err(|e| e.to_string())?;
    fs::create_dir_all(root.join("protos")).map_err(|e| e.to_string())?;
    write_text(&root.join(".gitignore"), "environments/.env.local\n")?;
    let proj = ProjectYaml {
        schema_version: 1,
        name: name.to_owned(),
        version: "1.0.0".to_owned(),
        description: "Wiredeck YAML API Project".to_owned(),
        default_environment: "local".to_owned(),
        auth: AuthConfig {
            auth_type: "none".to_owned(),
            ..AuthConfig::default()
        },
        headers: Vec::new(),
        query: Vec::new(),
        globals: BTreeMap::new(),
        pipeline: PipelineYaml::default(),
        protos: ProtosConfigYaml {
            include_dirs: vec!["./protos".to_owned()],
        },
    };
    let yaml = serde_yaml_ng::to_string(&proj).map_err(|e| e.to_string())?;
    write_text(&root.join("project.yaml"), &yaml)?;
    let mut services = BTreeMap::new();
    services.insert("default".to_owned(), "http://127.0.0.1:8080".to_owned());
    save_environment(
        root,
        &EnvironmentDoc {
            id: "local".to_owned(),
            name: "Local".to_owned(),
            color: "#22c55e".to_owned(),
            network: EnvNetworkConfig {
                proxy: "direct".to_owned(),
                insecure_tls: true,
                timeout_ms: 30000,
            },
            services,
            variables: BTreeMap::new(),
        },
    )?;
    load_project(root, Some("local"))
}

/// Generates a default relative file path for a newly created endpoint.
pub fn default_rel_path_for(endpoint: &EndpointDoc) -> String {
    let ext = match endpoint.kind {
        ProtocolKind::Http => "http.yaml",
        ProtocolKind::Ws => "ws.yaml",
        ProtocolKind::Aisse => "aisse.yaml",
        ProtocolKind::Mcp => "mcp.yaml",
        ProtocolKind::Grpc => "grpc.yaml",
    };
    let slug = sanitize_slug(&endpoint.name);
    let folder = if !endpoint.folder_path.is_empty() {
        endpoint.folder_path.trim_matches('/').to_owned()
    } else if endpoint.kind == ProtocolKind::Mcp {
        "mcp".to_owned()
    } else {
        "collections/general".to_owned()
    };
    format!("{folder}/{slug}.{ext}")
}

/// Expands a leading `~` or `~/` (`~\`) against `$HOME` / `%USERPROFILE%`.
pub fn expand_tilde(raw: &str) -> std::path::PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(trimmed));
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return std::path::PathBuf::from(home).join(rest);
        }
    }
    std::path::PathBuf::from(trimmed)
}

/// Converts a display name into a filesystem-safe slug.
/// Produces a deterministic hash slug for non-empty non-ASCII names (e.g. Chinese tags/schemas)
/// so repeated imports group into the same folder and overwrite schemas idempotently.
pub fn sanitize_slug(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if matches!(
            ch,
            '-' | '_' | ' ' | '/' | '.' | ':' | '<' | '>' | '[' | ']' | '«' | '»'
        ) && !out.ends_with('_')
        {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        let clean = input.trim();
        if clean.is_empty() {
            format!("item_{}", &uuid::Uuid::new_v4().simple().to_string()[..6])
        } else {
            use sha2::{Digest, Sha256};
            let digest = Sha256::digest(clean.as_bytes());
            format!(
                "item_{:02x}{:02x}{:02x}{:02x}",
                digest[0], digest[1], digest[2], digest[3]
            )
        }
    } else {
        trimmed.to_owned()
    }
}

/// Convenience helper for tests using an isolated `Storage`.
#[allow(dead_code)]
pub fn load_project_with_storage(
    root: &Path,
    env_id: Option<&str>,
    db: &Storage,
) -> Result<ProjectData, String> {
    let mut proj = load_project(root, env_id)?;
    let rv = db.get_runtime_vars(&proj.id, &proj.active_environment)?;
    proj.runtime_vars = rv;
    let (_, resolved) = resolve_variables(&proj, &proj.active_environment, &BTreeMap::new());
    proj.resolved_variables = resolved;
    Ok(proj)
}

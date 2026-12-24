<div align="center">

<img src="assets/icon.png" width="108" alt="Wiredeck 应用图标" />

# Wiredeck

[English](README.md) · **简体中文**

**本地优先的多协议 API 调试工作台**

在同一个桌面应用里调试 HTTP、WebSocket、gRPC、AI SSE 和 MCP。<br />
接口定义随代码提交，调试草稿和请求历史留在本机。

[![GitHub Release](https://img.shields.io/github/v/release/syvol/wiredeck?style=flat-square&color=047857&label=Release)](https://github.com/syvol/wiredeck/releases/latest)
[![CI](https://github.com/syvol/wiredeck/actions/workflows/ci.yml/badge.svg)](https://github.com/syvol/wiredeck/actions/workflows/ci.yml)
[![Rust + NSH](https://img.shields.io/badge/Rust_%2B_NSH-桌面应用-334155?style=flat-square)](https://nsh.dev/)

**[下载安装](https://github.com/syvol/wiredeck/releases/latest)** · [快速上手](#快速上手) · [协议能力](#协议能力) · [从源码运行](#从源码运行) · [反馈问题](https://github.com/syvol/wiredeck/issues)

</div>

---

## 快速上手

从 [GitHub Releases](https://github.com/syvol/wiredeck/releases/latest) 选择对应系统的安装包：

| macOS | Windows | Linux |
| :--- | :--- | :--- |
| Apple 芯片 | x64 | x64 / ARM64 |
| 打开 `.dmg`，将 Wiredeck 拖入「应用程序」 | 运行 `-setup.exe` | 安装 `.deb` 或运行 `.AppImage`，后者需要 GTK 4 |

**先发一个请求，不用建项目。** 把下面的命令粘贴到首页的速调输入框，按回车发送：

```sh
curl 'https://httpbin.org/get?from=wiredeck' -H 'Accept: application/json'
```

发送后，在响应 Body 里找到 `args.from`，它的值应为 `wiredeck`。切到 **耗时分析 & TLS**，就能看到时间花在了建连、等待首包，还是下载正文上。

> [!TIP]
> 已有接口定义？可以导入 OpenAPI 或 Postman 集合。想对照两次请求的差异，可以把标签页左右分屏，分别切换参数后发送。

## 协议能力

| 协议 | 调试方式 | 重点查看 |
| :--- | :--- | :--- |
| **HTTP** | REST、GraphQL、鉴权、变量提取与断言 | 响应正文、Headers、五阶段耗时、TLS、契约差异 |
| **WebSocket** | 建立长连接，发送和接收消息 | 双向帧时间线、消息内容与帧间隔 |
| **gRPC** | 从本地 Proto 或服务反射选择 RPC，发起一元或流式调用 | 消息帧、Headers、Trailers 和 gRPC 状态 |
| **AI SSE** | 调试 OpenAI 兼容接口、Anthropic、Gemini、Ollama 等 | 流式输出、原始事件、HTTP 错误正文、首 Token 延迟与生成速度 |
| **MCP** | 通过 stdio 或 Streamable HTTP 连接服务，发现并调用工具 | 工具参数、执行结果和本地进程日志 |

### AI SSE × MCP：跟踪一次工具调用

以「查询订单状态」为例，先单独验证订单工具，再让模型调用它。这样能分清问题出在模型请求、工具参数，还是工具本身。

1. **验证工具**：连接 MCP Server，找到 `query_order_by_id`，用测试订单号调用一次。
2. **挂载工具**：打开 AI SSE 请求，在「挂载 MCP」中选择该服务。Wiredeck 会把工具定义加入请求体。
3. **检查调用**：收到 `tool_calls` 后，核对参数，再执行工具或填入模拟结果让模型续写。
4. **定位异常**：遇到 `401` 先查 HTTP 响应头与原始 Body；返回 `200` 却没有输出时，对照 Raw SSE 和流式渲染结果。

<details>
<summary><strong>示例：配置 OpenAI 兼容的流式请求</strong></summary>

在当前环境的 `services` 中配置网关，例如：

```yaml
services:
  ai_gateway: https://api.openai.com
```

在项目的 `environments/.env.local` 中设置 `OPENAI_API_KEY`，然后新建 **AI SSE** 请求：

| 配置 | 值 |
| :--- | :--- |
| 适配器 | `openai-chat` |
| 服务 | `ai_gateway` |
| 方法与路径 | `POST /v1/chat/completions` |
| Header | `Authorization: Bearer {{OPENAI_API_KEY}}` |

```json
{
  "model": "gpt-4o-mini",
  "stream": true,
  "messages": [
    { "role": "user", "content": "帮我查询订单 ORD_2026_001 的状态。" }
  ]
}
```

将 `model` 换成网关可用的模型。若要查询真实订单，还需挂载能访问该订单的工具。

**注意：** 完整 URL 会覆盖环境服务地址。要让请求跟随环境切换，请使用相对路径，并在发送前确认地址栏下方的最终 URL。

</details>

## 用 Git 管理接口

一个 Wiredeck 项目就是一个目录。下面是示例项目的一部分：

```text
payment-api/
├── project.yaml                       # 项目配置与公共鉴权
├── collections/
│   ├── order/create_order.http.yaml   # HTTP 接口
│   └── ai/agent_chat.aisse.yaml       # 模型请求与工具挂载
├── environments/
│   ├── local.yaml                     # 本地服务地址与网络配置
│   └── .env.local                     # 私密变量，不提交到 Git
└── mcp/order_tools.mcp.yaml           # MCP 服务定义
```

**调试时**，切换「融合」「分屏」「纯调试」或「纯文档」视图。临时修改和请求历史保存在本地 SQLite 中，不必为了试一个参数改动接口文档。

**协作时**，把确认过的变更同步到文档，再通过 Git 审查 YAML 差异。共享配置中只引用 `{{变量名}}`，提交前确认 `.gitignore` 已排除 `environments/.env.local`。

## 从源码运行

安装 [Rust](https://rustup.rs/) 和 [NSH CLI](https://nsh.dev/docs/installation/)。NSH 版本应与 [Cargo.lock](ext/wiredeck-native/Cargo.lock) 中的 `nsh-core` 一致。

```sh
git clone https://github.com/syvol/wiredeck.git
cd wiredeck
nsh run
```

TSX 界面支持热更新；修改 Rust 扩展后，NSH 会重新构建并重启应用。

<details>
<summary><strong>命令行：批量测试与文档导出</strong></summary>

`wiredeck-cli` 与桌面应用共用 Rust 核心。将 `../payment-api` 替换成你的项目目录，在仓库根目录运行：

```sh
cargo build --manifest-path ext/wiredeck-native/Cargo.toml --bin wiredeck-cli

# 在 local 环境执行 HTTP 和 gRPC 用例，输出 JSON 报告
ext/wiredeck-native/target/debug/wiredeck-cli run ../payment-api --env local --cases --json

# 导出 Markdown 接口文档
ext/wiredeck-native/target/debug/wiredeck-cli export ../payment-api --format markdown --out api.md
```

如果设置了 `CARGO_TARGET_DIR`，请使用该目录下的 `debug/wiredeck-cli`。

</details>

<details>
<summary><strong>开发：检查、测试与打包</strong></summary>

```sh
nsh check                                              # Rust 与 TSX 类型检查
nsh test                                               # 无界面应用测试
cargo test --manifest-path ext/wiredeck-native/Cargo.toml --lib
python3 scripts/package.py build                       # 为当前平台打包
```

本机打包需要 Python 3.11+。平台依赖、签名和发布流程见[打包指南](docs/PACKAGING.md)。

</details>

---

<div align="center">

[架构与 YAML 规范](docs/ARCHITECTURE.md) · [打包与更新](docs/PACKAGING.md) · [版本记录](https://github.com/syvol/wiredeck/releases) · [报告问题](https://github.com/syvol/wiredeck/issues)

</div>

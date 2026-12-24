# Wiredeck 系统架构与 YAML 规范设计文档

> **定位**：基于 [longbridge/nsh](https://github.com/longbridge/nsh)（`v0.10.1`）打造的**极速、轻量、开源、Local-First** 多协议 API 研发与调试桌面端工具（Apifox / Postman 开源平替）。
>
> **目标平台**：Desktop 优先（macOS / Windows / Linux）
> **支持协议**：`HTTP / REST / GraphQL` · `WebSocket` · `AI SSE` · `MCP` · `gRPC`
> **存储规范**：Git 友好的纯文本 YAML 目录 + 本地 SQLite 运行态与历史库

---

## 目录

1. [产品定位与核心设计原则](#1-产品定位与核心设计原则)
2. [NSH 技术底座与总体分层架构](#2-nsh-技术底座与总体分层架构)
3. [十大核心功能模块全景设计](#3-十大核心功能模块全景设计)
4. [“调试工作台”核心交互：调试与文档的分合设计](#4-调试工作台核心交互调试与文档的分合设计)
5. [五大协议引擎与统一流模型深度设计](#5-五大协议引擎与统一流模型深度设计)
6. [YAML 本地文件存储规范](#6-yaml-本地文件存储规范)
7. [本地 SQLite 状态与历史库设计](#7-本地-sqlite-状态与历史库设计)
8. [NSH 原生组件映射与全局快捷键规范](#8-nsh-原生组件映射与全局快捷键规范)
9. [代码工程目录规划与 Rust 技术栈选型](#9-代码工程目录规划与-rust-技术栈选型)
10. [分阶段研发路线图](#10-分阶段研发路线图)

---

## 1. 产品定位与核心设计原则

### 1.1 解决的核心痛点
传统 API 工具（Postman / Apifox）普遍面临四个问题：
1. **Electron 性能与资源开销沉重**：冷启动耗时数秒、空载内存动辄 500MB~1.5GB+，渲染大体积 JSON（10MB+）或高频流式帧（WebSocket / SSE）易出现 DOM 卡顿。
2. **云端强绑定与 Git 协作割裂**：强迫登录账号、将接口集合锁死在私有云端或巨型单文件 JSON 中，无法随业务代码仓库一起进行 Git Diff、分支隔离与 PR Code Review。
3. **文档与调试两张皮**：要么完全没有文档能力（如极简 HTTP 客户端），要么将「修改文档」与「运行调试」强行拆成两个隔离页面，且随手改一个测试参数就会污染接口规范。
4. **AI 时代协议二等公民**：大模型流式推理（Thinking / Tool Calls / TTFT / TPS）与 MCP（Model Context Protocol）调试缺乏原生一等支持，更无法将本地 MCP Server 与大模型 SSE 流式接口打通联调。

### 1.2 性能与体验目标
| 维度 | 目标指标 | 实现保障 |
| :--- | :--- | :--- |
| **冷启动速度** | `< 80ms` | NSH 原生窗口壳 + LLRT（QuickJS）极速脚本引擎，无 Chromium 启动开销 |
| **空载内存占用** | `< 40MB` | 零 WebView 进程，Rust 核心引擎零拷贝缓冲管理 |
| **大载荷与高频流帧率** | `60 ~ 120 fps` | `<Editor>` / `<DataTable>` 原生虚拟化渲染 + Rust 端 `16ms` 批量合并推流 |
| **本地文件响应** | `< 10ms` | Rust `notify` 增量文件监听 + `serde_yaml` 快速解析 + SQLite 索引 |

### 1.3 四大核心设计原则
1. **Local-First & Git-Friendly**：无需注册登录即可全功能离线使用；一个项目即磁盘上一个干净的 YAML 目录，机密信息（`.env.local` / 系统 Keychain）与本地调试草稿（SQLite）严格隔离，绝不污染 Git 工作区。
2. **Spec × Debug 一体化且零侵入**：同一份 YAML 资产支持 **融合 / 分屏 / 纯调试 / 纯文档** 四种视图一键秒切，既能边看文档边调接口，也能一键切入极简发包或全屏文档设计。
3. **全协议一等公民**：用统一的 `UnaryExchange`（单次问答）与 `StatefulStream`（有状态帧流）抽象统一管理 `HTTP/GraphQL`、`WebSocket`、`AI SSE`、`MCP`、`gRPC` 五大协议，复用 80% 以上的检视与对比体验。
4. **AI 时代闭环工作流**：不仅支持 LLM SSE 流式渲染与 MCP Inspector，更首创 **`AI SSE × MCP` 本地联调闭环**——在 AI SSE 请求中一键挂载正在调试的本地 MCP Server，自动注入工具定义并代理执行 `tool_calls`。

---

## 2. NSH 技术底座与总体分层架构

### 2.1 关键架构边界决策

> **架构铁律：TSX（LLRT）只负责响应式 UI 编排与交互状态；所有网络协议 I/O、编解码、子进程管理、变量渲染、Schema 校验与本地存储必须全部下沉至 Rust `nshm`（`ext/wiredeck-native`）实现，严禁使用 JS 层的 `fetch` / `websocket` 发送业务请求。**

做出该决策的技术依据：
- NSH 内置的 JS `fetch` / `websocket` / `net` / `fs` 受限于能力沙箱与配额约束（如最大连接数 32、单帧上限 8MiB、单文件写入上限 8MiB）。
- JS `fetch` 无法精确采集 **DNS 解析 / TCP 握手 / TLS 握手 / TTFB 首包 / 正文下载** 五段微秒级耗时瀑布。
- 业务调试高度依赖 **跳过本地自签名 TLS 证书校验（`insecure_tls`）**、**按环境切换 HTTP/SOCKS5 代理**、**mTLS 双向客户端证书**、**任意自定义握手 Header** 以及 **gRPC 必需的 HTTP/2 Prior Knowledge 帧控制**，这些均只能在 Rust 网络栈中无损掌控。

### 2.2 分层架构图

```mermaid
flowchart TB
    subgraph UI["TSX UI 编排层 (LLRT + nsh/base + nsh/desktop)"]
        Shell["桌面外壳 (Window / TitleBar / Menu / Command ⌘K)"]
        Explorer["资产目录树 (Tree: 接口 / 用例 / Schemas / MCP / Protos)"]
        Workbench["调试 × 文档四态工作台 (DockArea + ResizablePanelGroup)"]
        Editors["融合编辑器 (DataTable KV / Schema 补全 Editor / RichEditor)"]
        Inspectors["结果与流检视器 (TextView Streaming / DiffView / Terminal)"]
    end

    subgraph Bridge["nshm 跨语言桥接层 (wiredeck-native)"]
        UnaryAPI["单次调用接口 (async fn -> Promise)"]
        StreamAPI["有状态流会话 (#[class] StreamSession::next_batch)"]
        Coalescer["16ms (~60fps) 环形背压缓冲与帧合并器 (Frame Coalescer)"]
    end

    subgraph Core["Rust 核心引擎层 (ext/wiredeck-native)"]
        Runtime["统一执行调度器 (Tokio + Connection Pool + CancellationToken)"]
        subgraph Engines["五大协议引擎"]
            HTTP["HTTP / GraphQL (hyper + rustls)"]
            WS["WebSocket (tokio-tungstenite)"]
            AISSE["AI SSE (SSE Parser + LLM Adapters)"]
            MCP["MCP (stdio 子进程 + Streamable HTTP)"]
            GRPC["gRPC (protox + prost-reflect + tonic)"]
        end
        Pipeline["流水线引擎 ({{var}} 模板 / JSONPath 提取断言 / rquickjs 沙箱)"]
        SchemaEng["Schema 引擎 ($ref 解析 / 校验 / 响应反推 / Contract Drift)"]
        Storage["双层存储 (YAML Git 文件 + notify 监听 | rusqlite + keyring)"]
    end

    UI --> UnaryAPI
    UI <--> StreamAPI
    StreamAPI --- Coalescer
    UnaryAPI --> Runtime
    Coalescer <--> Runtime
    Runtime --> Engines
    Runtime --> Pipeline
    Runtime --> SchemaEng
    Core --> Storage
```

### 2.3 高频流式防卡顿机制（Rust -> TSX 批量拉取）
参考 NSH 原生 `WebSocketConnection.read()` 的异步拉取范式，在 `ext/wiredeck-native/src/lib.rs` 导出有状态的 `#[class] pub struct StreamSession`：
1. **Rust 后台采集**：启动连接后在 Tokio 任务中持续读取 SSE Chunk / WS Frame / gRPC Message / MCP Notification，写入有界环形通道（Bounded Ring Channel），防止内存无限膨胀。
2. **16ms 帧合并（Frame Coalescing）**：`pub async fn next_batch(&self) -> Result<Option<StreamBatch>, JsError>` 在收到第一帧后最多等待 `16ms`（或累计达到阈值条数）即打包返回一批 `Vec<WireFrame>` 及聚合后的最新遥测指标（如 AI SSE 的增量文本、TTFT、TPS）。
3. **TSX 零抖动消费**：TSX 侧通过单一循环 `while (const batch = await session.nextBatch())` 批量写入 `signal()`（配合 `batch()` 合并响应式更新）。即使高频 WS 每秒推送 5,000 帧或本地模型每秒输出 500 Tokens，跨 FFI 边界也严格收敛在 `≤ 60次/秒`，UI 渲染始终丝滑。

---

## 3. 十大核心功能模块全景设计

```text
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 顶部栏 (TitleBar): [项目切换器 ▾]  [⌘K 全局搜索 / 粘贴 cURL]   [环境: Staging ▾] [⚙] │
├──────┬─────────────────────┬────────────────────────────────────────────────────┤
│ 活动栏│   左侧资产树面板     │               主工作区 (<DockArea>)                 │
│      │                     │  支持多标签页、左右/上下分屏拖拽、浮动独立子窗口       │
│ 📁   │  • 接口与目录 (5协议)│  ┌──────────────────────────────────────────────┐  │
│ 接口  │  • 接口下挂调试用例  │  │ 视图模式: [🔀 融合] [◫ 分屏] [⚡ 纯调试] [📖 纯文档]│  │
│      │                     │  └──────────────────────────────────────────────┘  │
│ 🧱   │  • 公共数据模型      │                                                    │
│ 模型  │  • .proto / MCP源  │           【核心：调试 × 文档一体化工作台】            │
│      │                     │                                                    │
│ 🧪   │  • 集合测试套件      │                                                    │
│ 测试  │                     ├────────────────────────────────────────────────────┤
│      │                     │ 底部抽屉 (可折叠): 控制台日志 / MCP Stderr 终端 / 抓包 │
│ 🕒   │  • 本地运行历史      │                                                    │
└──────┴─────────────────────┴────────────────────────────────────────────────────┘
```

### M1：项目中心与速调区（Project Hub & Global Scratchpad）
- **本地目录即项目**：每个 Project 对应磁盘上一个独立文件夹（如业务仓库中的 `./api-docs/` 或独立目录），打开即自动挂载，无需云端注册。
- **多项目并行**：标题栏左上角提供项目切换器，支持列表秒切最近项目、创建/打开文件夹，并支持通过 `nsh/desktop` 的 `Window.open()` 同时打开多个独立桌面窗口分别处理不同项目。
- **全局临时速调区（Scratchpad）**：按 `⌘N` 随时创建不归属任何项目的临时请求（或直接粘贴一段 `cURL` 立即执行），全部缓存在本地 SQLite，调通后支持一键「保存至指定项目的某个目录」。
- **Git 变更实时感知**：Rust 侧通过 `notify` 监听项目目录；当同事执行 `git pull` 或在外部 IDE 编辑 YAML / `.proto` 文件时，自动增量重载资产树与打开的视图（若存在本地冲突则提示保留或重载）。

### M2：环境、多服务与机密管理（Environment, Multi-Service & Secrets）
- **多前置服务地址（Multi-Service Base URLs）**：针对微服务与多协议并存场景，每个环境（`local` / `staging` / `prod`）定义一组命名的 `services`（如 `default`、`ai_gateway`、`quote_ws`、`order_grpc`）。接口绑定 `service` 名并写相对路径，右上角切换环境时，所有协议端点地址一键联动切换；同时也兼容在地址栏直接写完整 URL 或 `{{custom_url}}` 覆盖。
- **按环境绑定网络策略**：支持在环境文件内声明该环境专属的代理配置（`http://` / `socks5://` / `system` / `direct`）、自签名证书开关（`insecure_tls`）与 mTLS 客户端证书路径（例如测试环境自动走内网代理 + 跳过自签名校验，切到生产环境自动切回严格校验证书）。
- **四层变量作用域与优先级**（自上而下高优先级覆盖低优先级）：
  1. **`Runtime` 运行态临时变量**（存储于本地 SQLite）：登录后由后置提取器自动写入的临时 `access_token` / `session_id`，绝不修改磁盘 YAML 文件，防止弄脏 `git status`（提供按钮一键持久化到 `.env.local`）。
  2. **本地机密层（`.env.local` / 系统 Keychain）**：自动加入 `.gitignore`，存放个人 `OPENAI_API_KEY`、线上账号密码、私密 Token，同名变量自动覆盖共享环境配置。
  3. **当前激活环境（`environments/<env>.yaml`）**：团队通过 Git 共享的环境变量。
  4. **项目全局变量（`project.yaml` -> `globals`）**：跨环境共享的全局常量（如 `api_version`、`app_id`）。
- **编辑器内联变量体验**：在 URL、Header、Body 中输入 `{{` 时触发 `<Editor onCompletionRequest>` 列出全部可用变量及其当前生效值和来源层；鼠标悬停变量名（`onHover`）弹出实际解析值与来源；未定义变量通过 `<Editor decorations>` 标红提示。

### M3：资产目录树与公共数据模型（Asset Explorer & Shared Schemas）
- **五大协议自然混排**：`collections/` 下按业务领域自由嵌套目录，同一业务目录可同时存放 `*.http.yaml`、`*.ws.yaml`、`*.aisse.yaml`、`*.grpc.yaml`，并以醒目彩色协议徽章区分（`GET`/`POST`/`WS`/`SSE`/`MCP`/`gRPC`）。
- **目录级配置继承（`_folder.yaml`）**：任意目录可定义公共 `service`、`auth`、`headers` 与 `pre_request` 流水线，子目录与子接口默认 `auth: inherit`，逐级向下继承，避免每个接口重复配置鉴权。
- **单接口多调试用例（Saved Cases）**：一个接口文件维护唯一一份规范文档（`spec:`），同时挂载 `0..N` 个命名调试用例（`cases:`，如 `✅ 正常下单`、`❌ 库存不足`）。左侧 `<Tree>` 展开接口即可直接切换或新建 Case。
- **公共数据模型库（`schemas/`）**：集中管理可复用的对象模型（如 `User`、`Order`、`ApiError`、`Pagination`），支持通过 `$ref: "../../schemas/User.schema.yaml"` 在 HTTP Body、响应文档、WS 事件字典及 AI Structured Output 中跨文件引用，一处修改全局生效。
- **协议共享资产区**：独立面板管理 `mcp/`（项目共享的 MCP Server 清单）与 `protos/`（项目关联的 `.proto` 根目录与编译缓存）。

### M4：调试 × 文档四态工作台（Unified Spec-Debug Workbench）
Wiredeck 最核心的交互模块，打通「规范文档设计」与「极速在线调试」，支持 `融合 / 分屏 / 纯调试 / 纯文档` 四态切换、三层状态防 Git 污染隔离与响应契约偏离检测。详细设计见[第 4 节](#4-调试工作台核心交互调试与文档的分合设计)。

### M5：五大协议执行引擎（Multi-Protocol Execution Engines）
基于 Rust Tokio 构建的统一网络与子进程执行引擎，屏蔽不同协议底层连接管理、取消信号（`CancellationToken`）、重连与帧流分发差异。详细设计见[第 5 节](#5-五大协议引擎与统一流模型深度设计)。

### M6：前后置流水线与断言脚本（Pipeline, Extractors, Assertions & Scripting）
- **变量模板与内置动态函数**：在 URL、Header、Query、Body、Auth 及 gRPC Metadata 中统一解析 `{{var_name}}` 以及内置函数：
  - `{{$uuid}}`、`{{$timestamp}}`（秒）、`{{$timestampMs}}`（毫秒）、`{{$isoTimestamp}}`
  - `{{$randomInt(min, max)}}`、`{{$randomEmail}}`、`{{$randomString(len)}}`
  - `{{$base64(str)}}`、`{{$sha256(str)}}`、`{{$hmacSha256(payload, secret)}}`
- **两级处理引擎（极速优先 + 完整可编程兜底）**：
  1. **零代码声明式提取与断言（Rust 原生执行，耗时 `< 0.1ms`）**：覆盖 90% 日常场景。通过表格配置变量提取（从 `body.jsonpath` / `header` / `cookie` / `regex` 提取写入 `Runtime` 变量）与声明式断言（支持 `status == 200`、`latency_ms < 300`、`ttft_ms < 800`、`$.code == 0`、`$.items.length > 0` 等表达式）。
  2. **轻量隔离 JS 脚本沙箱（`rquickjs`）**：覆盖自定义网关签名、动态加解密、复杂前置计算等剩余 10% 场景。提供简洁的 `wd.*` API（`wd.env.get/set`、`wd.req`、`wd.res`、`wd.crypto`、`wd.test`、`wd.assert`），同时提供轻量兼容层支持常见 Postman `pm.environment` / `pm.response` / `pm.test` 脚本平滑迁移。

### M7：批量集合测试（Collection Runner）
- **目录与自定义链路编排**：选中任意目录或勾选跨协议用例链（例如：`1. HTTP 登录提 Token -> 2. HTTP 创建订单 -> 3. gRPC 查询订单状态 -> 4. WS 验证事件推送`），支持顺序执行与并发压测模式。
- **数据驱动测试（Data-Driven）**：支持导入本地 `CSV` / `JSON` 数据集逐行注入变量迭代执行。
- **聚合测试报告与 CLI 复用**：实时展示用例通过率、断言明细、P50/P95/P99 延迟分布；由于执行引擎完全在 Rust 中独立于 UI，后续可直接包装为无头命令行 `wiredeck-cli run ./collections/order --env staging` 接入 GitHub Actions / GitLab CI。

### M8：历史记录、抓包检视与 Diff 引擎（History, Wire Inspector & Diff）
- **本地 SQLite 历史库**：每次发送请求或建立长连接自动记录完整快照（支持配置保留天数与单条体积裁剪上限），按项目、协议、URL、状态码、时间范围毫秒级检索，一键还原至工作台回放。
- **全能 `<DiffView>` 对比引擎**：支持四大高频对比场景：
  1. **历史回归对比**：本次响应 vs 上一次（或任意历史记录）响应。
  2. **跨环境对比**：同一接口在 `Staging` vs `Prod` 环境返回结果对比。
  3. **契约偏离对比**：文档定义的期望 Schema/示例 vs 实际返回报文。
  4. **AI A/B 对比**：同一 Prompt 发往两个不同大模型（或不同 `temperature`）的流式输出对比。
- **底层抓包检视**：展示真实发送的 HTTP 原始请求头、实际解析 IP、HTTP 协议版本（`HTTP/1.1` / `H2`）、五段耗时瀑布图、重定向跳转链以及服务端 TLS 证书链（签发者、有效期、SAN 域名）。

### M9：导入导出与代码生成（Interop & Codegen）
- **生态无痛导入**：
  - **OpenAPI 3.0 / 3.1（JSON/YAML 或本地/远程 Swagger URL）**：支持**智能增量同步合并**——仅更新接口 `spec:` 与 `schemas/`，**绝对保留**团队已经手写好的 `cases:`、`pipeline:` 与人工备注，支持同步前用 `<DiffView>` 预览差异。
  - **Postman Collection v2.1 & Environment JSON**、**Apifox 导出 JSON**。
  - **cURL 命令**：在 URL 栏或 `⌘K` 直接粘贴即可即时拆解为 HTTP/AI SSE 请求。
  - **MCP 配置**：直接粘贴 Claude Desktop (`claude_desktop_config.json`) 或 Cursor (`.cursor/mcp.json`) 的 `mcpServers` JSON 批量导入。
  - **`.proto` 文件与目录**。
- **文档导出与代码生成**：
  - 一键导出标准 **OpenAPI 3.1**、**Markdown 接口文档**或**离线单文件交互式 HTML 文档**。
  - **按目录导入和导出**。右键目录或打开目录设置，选择「导入」可将接口导入当前目录，从历史记录重新导入时也会优先使用当前目录。选择「导出」会包含当前目录及其子目录，保留上级路径前缀和服务配置，仅携带接口直接或间接引用的模型。文档写入 `exports/<目录相对路径>/`，例如 `exports/collections/order/openapi-3.1.yaml`。按目录导出到 Apifox 时，从选中的目录开始保留层级，仅列出 HTTP、SSE 接口及其用例和依赖模型，不包含项目级运行器数据。
  - **导出到 Apifox**。默认勾选已保存的 HTTP / SSE 接口、调试用例和全部数据模型。可以取消不需要的模型，已选接口依赖的模型会自动保留。请求、响应和模型内的共享引用统一使用导出模型的 `#/components/schemas/…` 标识。集合运行器的 CSV / JSON 测试数据需单独勾选。右侧先选团队，再选项目、分支、模块与目录。只有一个团队时自动选中。离线也能预览发送内容。
  - [Apifox 个人访问令牌](https://apifox-openapi.apifox.cn/doc-4296599) 默认仅本次使用。可在「全局设置 → 访问令牌」验证并保存，也可在导出时勾选「记住令牌」。同一系统用户的所有项目共用一枚令牌，保存在 macOS 钥匙串、Windows 凭据管理器或 Linux Secret Service 中。再次打开 Apifox 导出页时会自动连接并获取有权访问的项目，手动断开后可换用其他令牌。可在设置中更换、删除本机副本。删除不会撤销 Apifox 上的令牌。凭据库不可用时仍可手动输入，令牌不会写入项目文件或设置数据库。
  - `src/apifox/` 组织导出内容，`ext/wiredeck-native/src/apifox.rs` 按 [Apifox CLI](https://docs.apifox.com/cli-command-options) 2.2.12 使用的客户端协议通信。确认后才提交一次导入，默认合并冲突，保留未匹配的资源与根目录鉴权。不会展开环境变量或上传附件，仍需在预览中核对硬编码的敏感值。网络超时后先检查远端结果，再决定是否重试。
  - 基于当前已渲染变量的请求生成多语言可直接运行代码：`cURL`、`Rust (reqwest)`、`TypeScript (fetch)`、`Python (httpx)`、`Go (net/http)`、`grpcurl`。

### M10：全局命令与桌面原生集成（Command Palette, Shortcuts & Desktop Shell）
- **`⌘K` 全局命令面板（`<Command>`）**：一框直达——模糊搜索跨项目接口与 Case、切换环境、粘贴 cURL 创建请求、快速执行已连接的 MCP Tool、切换工作台视图模式与主题。
- **原生桌面融合**：使用 `nsh/desktop` 隐藏系统标题栏自绘一体化 `<TitleBar>`（自动避让 macOS 红绿灯 / Windows 窗口按钮）、注册原生顶部应用菜单栏、右键 `<ContextMenu>`、可选系统托盘（显示活跃长连接数量与快速唤起）以及完整的 shadcn/ui CSS Tokens 深浅色主题体系。

---

## 4. “调试工作台”核心交互：调试与文档的分合设计

### 4.1 四态视图切换架构
在每个接口 Tab 顶部工具栏提供轻量分段切换器（`<ToggleGroup>`），支持快捷键一键秒切，既可设置全局默认模式，也支持每个 Tab 独立记忆：

| 模式 | 快捷键 | 定位 | 界面呈现特征 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **🔀 融合模式（Blended）** | `⌘1` | **默认推荐**，文档与调试揉在一起 | 顶部单行可折叠摘要；参数 `<DataTable>` 合并调试列与文档列；Body 旁带可收起 Schema 侧栏并驱动代码补全/校验；响应区带契约偏离提示 | 日常 80% 前后端联调、边调边补字段说明 |
| **◫ 分屏对照（Split）** | `⌘2` | 左文档、右调试同屏对照 | `<ResizablePanelGroup>` 左右分栏：左侧渲染完整富文本接口文档与模型树，右侧为高密度纯调试区 | 对照复杂文档首次接入、边调边撰写长篇接入指南 |
| **⚡ 纯调试（Zen Debug）** | `⌘3` | 彻底分开之极简调试器 | 隐去文档标题、状态标签、类型/必填/说明列与 Schema 侧栏，界面极度清爽克制 | 高频排查故障、盯 WS/SSE/MCP 实时流、窄屏多 Tab 并排 |
| **📖 纯文档（Doc Studio）** | `⌘4` | 彻底分开之文档阅读与设计 | 隐藏运行态响应区与临时调试栏，全屏呈现高颜值文档阅读（`<TextView>`）或可视化设计器（`<RichEditor>` + Schema 树） | 评审接口设计、查阅文档、导出分享、离线看 MCP/WS 字典 |

### 4.2 融合模式（Blended Mode）界面线框图

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│ 🟢 POST  [default ▾] /v1/orders     [已发布 ▾]  [🔀融合|◫分屏|⚡调试|📖文档] [Send ⌘↩]│
│ 📝 创建主订单 · 支持普通与预售下单，重试需保持 Idempotency-Key 一致    [展开完整文档 ▾] │
├──────────────────────────────────────────────────────────────────────────────────┤
│ 用例: [● 本地草稿*] [✅ 正常 Web 下单] [❌ 库存不足(409)] [+]   [保存用例 ⌘S] [同步文档]│
├──────────────────────────────────────────────────────────────────────────────────┤
│ Query(2) │ Headers(3) │ Body(JSON) │ Auth(继承:Order) │ 提取与断言(2) │ 脚本      │
├────┬───────────────┬──────────────────────┬───────────────┬──────────────────────┤
│ ✓  │ 参数名 (Key)  │ 调试值 (Value)        │ 类型 / 必填    │ 说明与枚举 (Doc)      │
├────┼───────────────┼──────────────────────┼───────────────┼──────────────────────┤
│ ☑  │ channel       │ [ web            ▾ ] │ enum  *必填   │ 渠道: web|ios|h5     │
│ ☑  │ coupon_id     │ {{test_coupon}}      │ string 选填   │ 优惠券ID，留空不使用  │
├────┴───────────────┴──────────────────────┴───────────────┴──────────────────────┤
│ Body (JSON)                                   [Schema校验: ✓ 通过] [一键生成示例] │
│ ┌───────────────────────────────────────────────────┬──────────────────────────┐ │
│ │ 1  {                                              │ 📖 Body 字段约束 (可折叠)  │ │
│ │ 2    "sku_id": "SKU_1001",                        │ • sku_id (string*) 商品码 │ │
│ │ 3    "quantity": 2                                │ • quantity (int*) >= 1   │ │
│ │ 4  }                                              │ • remark (string) 备注    │ │
│ └───────────────────────────────────────────────────┴──────────────────────────┘ │
│  ↳ <Editor> 由 Schema 驱动：输入引号自动补全字段名、枚举值，类型不匹配实时波浪线标黄   │
├═══════════════════════════════ 响应与契约检视区 ═══════════════════════════════════┤
│ 200 OK · 43ms (DNS 2│TCP 8│TLS 11│TTFB 20│DL 2) · 1.2KB    [⚠️ 契约偏离: +1 字段]  │
│ [实际响应] [期望响应文档 (200/409)] [🔀 契约 Diff] [Headers(9)] [瀑布图] [断言 2/2] │
│ { "order_id": "ORD_99", "pay_url": "https://...", "new_flag": true }             │
│ 💡 检测到实际返回新增 `new_flag (boolean)` —— [查看 Diff] [一键同步至 200 响应文档] │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### 4.3 防 Git 污染的「三层状态隔离机制」

解决“把调试和文档揉在一起后，随手改个测试值就弄脏 Git 仓库”的关键机制：

```mermaid
flowchart LR
    EditVal["调试时修改 Value / Body"] --> Draft["Layer 1: Working Draft (本地 SQLite)\nTab 显示草稿圆点，零磁盘 YAML 写入，git status 绝对干净"]
    Draft -- "⌘S 保存 / 另存为 Case" --> Cases["Layer 2: Saved Cases (YAML cases: 节点)\n固化为可复用的命名测试场景，提交 Git 共享"]
    Draft -- "点击「同步至文档 Spec」\n(先用 DiffView 预览变更)" --> Spec["Layer 3: Endpoint Spec (YAML spec: 节点)\n正式更新接口契约参数与响应 Schema"]
    EditDoc["修改文档列 (类型/必填/说明)\n或在纯文档模式编辑"] -- "⌘S 保存" --> Spec
```

- **默认安全原则**：你在融合模式里把 `quantity` 从 `2` 改成 `9999` 测边界条件，只写入 SQLite `working_drafts`，磁盘 YAML 零改动；点击「重置为当前 Case」即可一键恢复。
- **契约偏离自动闭环（Contract Drift Detection）**：收到真实响应后，Rust `schema` 引擎自动与 `spec.responses["<status>"]` 比对：
  - 若发现缺失必填字段、字段类型漂移（文档为 `integer` 实际返回 `string`）或新增字段，在响应栏温和提示。
  - 点击 **「一键同步至响应文档」**，Rust 反向推导增量 Schema 并弹出 `<DiffView>`，确认后无损合并写回 `spec.responses`（保留原有人工填写的 `description` 不丢失！）。

### 4.4 五大协议的「文档 × 调试」联动矩阵

| 协议 | 文档（`spec:`）沉淀什么？ | 揉进调试时产生什么联动？ |
| :--- | :--- | :--- |
| **HTTP / GraphQL** | Path / Query / Header / Body Schema（支持 `$ref`）、多状态码响应 Schema、状态标签与业务备注 | 文档枚举在调试表格中直接变成下拉选择框；Schema 驱动 `<Editor>` 字段补全与类型报错；真实响应自动执行契约偏离检测与一键回写 |
| **WebSocket** | 握手参数说明 + **收发事件字典（`events.send` / `events.receive`）** | 文档中的每条 `events.send` **自动成为调试区「一键发包预设模板」**；收到服务端推送帧时按 `match` 规则自动匹配 `events.receive`，在帧列表标注事件名并做结构校验 |
| **AI SSE** | 模型端点说明、**Prompt 模板与变量槽位文档**、参数范围说明、关联的 Tools / Structured Output Schema、标杆输出示例 | 融合模式顶部展示 Prompt 意图与槽位说明；下方 `<TextView streaming>` 实时渲染输出；一键 `<DiffView>` 将本次流式结果与文档中的「标杆输出示例」做回归对比 |
| **MCP** | Server 启动命令/端点说明、必填环境变量说明（如 `DATABASE_URL`）、**离线固化的 `tools`/`resources`/`prompts` 文档快照与人工备注** | 即使他人本地未启动该 MCP Server，切到 `[📖 纯文档]` 仍可完整查阅工具列表与入参说明；连线后自动比对线上 `tools/list` 与本地快照的漂移，并用 Schema 表单直接发起 `tools/call` 调试 |
| **gRPC** | **零重复书写**：直接提取 `.proto` 注释（`///`）与 Message 定义生成结构化文档，YAML 仅需补充业务级说明与常见错误码备注 | 调试 `<Editor>` 编辑请求 JSON 时，自动按 `prost-reflect` 的 `MessageDescriptor` 提供字段/枚举补全，鼠标悬停（`onHover`）直接显示 `.proto` 里的原生字段注释 |

---

## 5. 五大协议引擎与统一流模型深度设计

### 5.1 Rust 侧统一抽象数据结构

所有协议收敛到 **单次问答（`UnaryExchangeResult`）** 与 **长连接帧流（`WireFrame`）** 两大模型，使检视器、历史库、搜索与 Diff 在五大协议间完全复用：

```rust
/// 微秒级五段网络耗时瀑布（用于 HTTP / AI SSE 首包 / gRPC / WS 握手）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimingWaterfall {
    pub dns_us: u64,
    pub tcp_us: u64,
    pub tls_us: u64,
    pub ttfb_us: u64,
    pub download_us: u64,
    pub total_us: u64,
}

/// 统一单次请求响应结果（HTTP / gRPC Unary / MCP 单次 RPC）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnaryExchangeResult {
    pub protocol: ProtocolKind,          // Http | Grpc | Mcp
    pub status_code: i32,                // HTTP 200 / gRPC 0 (OK) / JSON-RPC 0
    pub status_text: String,
    pub remote_addr: Option<String>,
    pub http_version: Option<String>,
    pub tls_cert: Option<TlsCertSummary>,
    pub timing: TimingWaterfall,
    pub headers: Vec<(String, String)>,
    pub trailers: Vec<(String, String)>, // gRPC Trailing Metadata / HTTP Trailers
    pub body: PayloadData,               // Text | Json | BinaryRef(temp_id)
    pub size_bytes: u64,
    pub contract_drift: Vec<DriftIssue>, // 契约偏离明细
    pub assertions: Vec<AssertionResult>,
    pub extracted_vars: Vec<(String, String)>,
}

/// 统一流式会话帧（WS / AI SSE / gRPC Streaming / MCP JSON-RPC & Stderr）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WireFrame {
    pub seq: u64,
    pub timestamp_us: u64,
    pub delta_us: u64,                   // 距离上一帧间隔
    pub direction: FrameDirection,       // Outgoing | Incoming | System
    pub channel: String,                 // "ws.text" | "sse.data" | "ai.reasoning" | "ai.content" | "ai.tool_call" | "mcp.rpc" | "mcp.stderr" | "grpc.msg"
    pub matched_event: Option<String>,   // 自动匹配到的文档事件名（如 "order.paid"）
    pub summary: String,                 // 截断的单行摘要，供 <DataTable> 极速渲染
    pub payload: PayloadData,
    pub size_bytes: u32,
}
```

### 5.2 各协议引擎详细技术设计

#### ① HTTP / REST / GraphQL 引擎
- **底层实现**：`hyper` + `hyper-util` + `rustls`（自定义 `TimedConnector` 精准拦截 DNS 解析、TCP 连接与 TLS 握手时间点，产出微秒级 `TimingWaterfall` 并提取对端 X.509 证书链）。
- **Body 与大文件**：支持 `JSON`、`GraphQL`（内建 Introspection 查询拉取 Schema，在 `<Editor>` 提供查询语句补全）、`Multipart Form-Data`（Rust 流式分块读取本地文件，支持 GB 级上传不占内存）、`x-www-form-urlencoded`、`Raw`、`Binary`。
- **鉴权与会话**：内置 `Inherit`、`Bearer`、`Basic`、`API Key (Header/Query)`、`Digest`、`AWS SigV4`、`OAuth 2.0`（结合 NSH `UrlScheme` 拦截本地回环回调完成 PKCE 授权码换取）；支持按项目隔离的自动 Cookie Jar 与重定向链路追踪。

#### ② WebSocket 引擎
- **底层实现**：`tokio-tungstenite`（复用环境的 Proxy 与 TLS 策略，支持自定义握手 `Authorization`、`Cookie` 与 `Sec-WebSocket-Protocol`）。
- **核心调试特性**：
  - **消息预设栏（Message Presets）**：与 YAML `spec.events.send` 双向打通，一键填入并发送，支持多条预设连续编排发送。
  - **自动心跳任务**：支持配置定时发送协议级 `Ping` 帧或自定义应用层 JSON 心跳文本（记录每次 `Pong` RTT 耗时）。
  - **多格式帧解码**：单帧详情支持在 `JSON`、`Plain Text`、`Hex Dump`、`Base64` 间无损切换，且支持关联项目内的 `.proto` Message 对二进制帧实时反序列化预览。

#### ③ AI SSE 引擎（LLM 原生流式工作台）
- **双模协议解析**：
  1. **通用 SSE 解析器**：标准解析 `event:`、`id:`、`data:`、`retry:` 字段，将所有原始块写入 `WireFrame` 供 `<DataTable>` 逐帧查看。
  2. **内置 LLM 语义适配器**：自动探测或手动选择 `openai-chat`、`openai-responses`、`anthropic-messages`、`gemini`、`ollama` 或自定义 JSONPath 提取规则，实时聚合为结构化语义状态（`reasoning_text`、`content_text`、`tool_calls`、`usage`）。
- **流式 UI 与遥测指标**：
  - 响应主区采用 NSH 原生 `<TextView markdown={content} options={{ streaming: true }} />`，仅增量重绘尾部变化块，原生支持 GFM 表格、代码块一键复制与 LaTeX 数学公式。
  - 思考链（`reasoning_content` / `thinking`）独立展示在顶部可折叠 `<Collapsible>` 卡片内，并单独统计思考耗时。
  - 遥测状态条实时展示：**TTFT（首字延迟）**、**TPS（Tokens/s 生成速度）**、**Prompt / Reasoning / Completion Token 用量** 与总耗时。
  - **交互式 Tool Call 续写**：当模型返回 `tool_calls` 时渲染为结构化卡片；用户既可以手动填写模拟返回 JSON，也可以一键交给已挂载的本地 MCP Server 执行，随后点击 **「追加 Tool 结果继续下一轮对话」** 自动组装下一轮 `messages` 发包。
  - **A/B 双模型对比**：支持从当前 AI SSE 请求一键「派生对比列」，同时发往两个模型或两套参数并排观测速度与输出差异。

#### ④ MCP（Model Context Protocol）引擎与 `AI SSE × MCP` 联动闭环
- **全传输层支持**：
  1. **`stdio` 本地子进程模式**：由 Rust `tokio::process::Command` 直接拉起（支持 `npx`、`uvx`、`python`、`cargo run` 或任意可执行文件），显式注入自定义 `cwd` 与 `env`（自动合并 `.env.local` 机密变量）；`stdin`/`stdout` 走换行分隔 JSON-RPC 2.0 帧流，`stderr` 原始 ANSI 字节流实时推送至 NSH 原生 **`<Terminal readOnly />`** 面板排查报错。
  2. **`Streamable HTTP`（新版 MCP 标准）**：支持单端点 POST + SSE 混合响应、`Mcp-Session-Id` 会话保持、自定义鉴权头与断线重连。
  3. **`HTTP + SSE`（兼容旧版 MCP）**：自动解析 `endpoint` 事件并管理双通道通信。
- **MCP 交互工作台**：
  - 建连后自动完成 `initialize` -> `notifications/initialized` 握手并展示服务端能力矩阵（`tools`、`resources`、`prompts`、`logging`、`sampling`、`roots`）。
  - **Tools 调试器**：解析每个 Tool 的 `inputSchema`（JSON Schema），**自动生成表单控件**（开关、数字、枚举下拉、嵌套 JSON `<Editor>`），并支持一键「保存当前测试入参为 Case」与「固化工具列表到 YAML 离线快照」。
  - **全量 JSON-RPC 抓包**：所有客户端请求、服务端响应与异步通知（`notifications/tools/list_changed`、`notifications/message` 等）统一汇入帧时间线。
- **核心杀手锏 —— `AI SSE × MCP` 本地联调闭环**：

```mermaid
sequenceDiagram
    participant User as 开发者 (AI SSE 面板)
    participant Engine as Rust 协同引擎
    participant LLM as 大模型 API (SSE)
    participant MCP as 本地已连 MCP Server (stdio/HTTP)

    User->>Engine: 勾选挂载 MCP Server (如 postgres-mcp)，点击 Send
    Engine->>MCP: 读取缓存的 tools/list Schema
    Engine->>LLM: 自动将 MCP Tools 注入请求体 `tools` 字段并开启 SSE 流
    LLM-->>Engine: 流式输出 Thinking + Content + `tool_calls` (如 query_sql)
    Engine-->>User: 实时渲染流式内容 + 高亮 Tool Call 卡片
    alt 自动执行模式 / 用户点击确认执行
        Engine->>MCP: 转发执行 JSON-RPC `tools/call`
        MCP-->>Engine: 返回工具结果（同时记录至 MCP 帧流 & Terminal）
        Engine->>LLM: 自动追加 `role: "tool"` 消息发起下一轮 SSE 请求
        LLM-->>User: 流式输出最终回答
    end
```

#### ⑤ gRPC 引擎（零外部 `protoc` 依赖）
- **纯 Rust 免编译链路**：引入 **`protox`**（纯 Rust 实现的 `.proto` 词法语法编译器，用户机器无需安装任何 `protoc` 二进制）生成 `FileDescriptorSet`，交由 **`prost-reflect`** 构建内存 `DescriptorPool`，搭配 **`tonic` / `hyper` (HTTP/2)** 实现动态收发。
- **单行请求栏**。选择来源和目标服务后，在一个选择框里按服务、方法、消息类型或注释搜索 RPC。选中方法会同步调用模式、请求示例和字段提示，已有的自定义请求内容会保留。
  1. **服务端反射**。使用当前环境的服务地址或直接输入服务器地址，无需填写文件路径。通过 `grpc.reflection.v1` 发现服务，必要时使用 `v1alpha`。方法列表和实际调用都会按文件名向服务端分批补取依赖，标准 Protobuf 类型可由内置定义补齐。如果服务端未发布注解文件，仅在其余类型引用都能解析时继续。遇到缺失的消息类型时，可在方法下拉框中查看错误并重试。
  2. **本地 Proto 文件**。方法选择框内可以浏览本机文件、搜索 `project.yaml` 中 `protos.include_dirs` 目录下的定义，或一次加载全部项目文件。选择框按服务分组显示方法签名、调用类型及注释，支持手动刷新。
- **生成示例**。两种来源都按 RPC 的输入类型生成请求 JSON。展开嵌套消息和可选字段，为每个列表和 Map 填入一个示例项。每组 `oneof` 只填第一个分支，`Any` 使用 `google.protobuf.Empty` 占位。遇到循环引用时停止继续嵌套，并为过深或过大的消息限制展开范围。
- **四流模式全覆盖**：
  - **Unary**：复用单次问答视图，支持 JSON 动态转码为 Protobuf Wire 字节流发送，返回自动解码回 JSON，并展示 Initial Metadata、Trailing Metadata 与标准 `grpc-status`（`0 OK` ~ `16 UNAUTHENTICATED`）。
  - **Server / Client / Bidirectional Streaming**：复用统一的 `StreamSession` 与 `WireFrame` 时间线，支持像 WebSocket 一样反复发送多条 JSON 消息并主动点击 `Half-Close (结束发送流)`。

---

## 6. YAML 本地文件存储规范

### 6.1 标准项目磁盘目录结构

```text
payment-project/
├── project.yaml                       # 项目元信息、全局变量、公共鉴权、Proto 路径
├── .gitignore                         # 默认包含 environments/.env.local
├── environments/
│   ├── local.yaml                     # 本地开发环境
│   ├── staging.yaml                   # 测试环境
│   ├── prod.yaml                      # 生产环境
│   └── .env.local                     # 本地私有密钥覆盖（不入库）
├── schemas/                           # 公共可复用数据模型库
│   ├── CreateOrderReq.schema.yaml
│   └── ApiError.schema.yaml
├── protos/                            # 可选：项目内置 .proto 文件目录
│   └── order/v1/order.proto
├── mcp/                               # 项目共享 MCP Server 配置与离线文档快照
│   └── postgres.mcp.yaml
└── collections/                       # 业务目录树（支持无限嵌套与五大协议混排）
    ├── order/
    │   ├── _folder.yaml               # 目录级公共继承配置
    │   ├── create_order.http.yaml     # HTTP 接口（Spec + Pipeline + Cases）
    │   ├── order_events.ws.yaml       # WebSocket 接口（握手 + 事件字典 + 预设）
    │   └── watch_order.grpc.yaml      # gRPC 接口（方法绑定 + 流式预设）
    └── ai/
        └── agent_chat.aisse.yaml      # AI SSE 接口（Prompt 文档 + MCP 挂载 + Cases）
```

> **文件命名约定**：协议类型通过双后缀明确标识（`.http.yaml`、`.ws.yaml`、`.aisse.yaml`、`.mcp.yaml`、`.grpc.yaml`、`.schema.yaml`），既便于编辑器按文件名高亮，也使 Rust 扫描目录时无需预读全文即可秒建资产树索引。

### 6.2 九类核心 YAML 文件标准 Schema 示例

#### 1. `project.yaml`（项目全局配置）
```yaml
schema_version: 1
name: Payment Platform API
description: 支付与订单核心域全协议接口集合
default_environment: staging

# 公共鉴权与请求头（供所有目录默认继承）
auth:
  type: bearer
  token: "{{access_token}}"

headers:
  - name: X-Client-Name
    value: wiredeck
    enabled: true

# 项目级全局变量（最低优先级）
globals:
  api_version: "v1"
  default_currency: "CNY"

# gRPC .proto 搜索路径（支持相对项目目录或外部代码仓库路径）
protos:
  include_dirs:
    - "./protos"
    - "../backend-monorepo/proto"
```

#### 2. `environments/staging.yaml` 与 `environments/.env.local`
```yaml
# environments/staging.yaml（提交至 Git，团队共享）
schema_version: 1
name: Staging 测试环境
color: "#f59e0b"

# 按环境绑定的网络策略
network:
  proxy: "socks5://127.0.0.1:1080"   # direct | system | http://... | socks5://...
  insecure_tls: true                 # 允许自签名证书
  timeout_ms: 30000

# 多前置服务地址映射（全协议统一联动切换）
services:
  default: "https://staging-api.example.com"
  ai_gateway: "https://staging-llm.example.com"
  quote_ws: "wss://staging-ws.example.com"
  order_grpc: "staging-grpc.example.com:50051"

# 团队共享环境变量
variables:
  tenant_id: "org_staging_01"
  llm_model: "deepseek-reasoner"
  db_host: "10.20.1.15"
```

```dotenv
# environments/.env.local（自动写入 .gitignore，个人私有密钥，覆盖同名环境变量）
OPENAI_API_KEY=sk-proj-xxxxxxxxxxxx
POSTGRES_DSN=postgres://readonly:secret@10.20.1.15:5432/orders_staging
TEST_USER_PASSWORD=my-local-password
```

#### 3. `schemas/CreateOrderReq.schema.yaml`（公共数据模型）
```yaml
schema_version: 1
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
      maxLength: 200
      description: 用户订单备注（选填）
```

#### 4. `collections/order/_folder.yaml`（目录级继承配置）
```yaml
schema_version: 1
name: 订单中心
description: 涵盖订单创建、状态推送与流式监听接口
order: 10                            # 目录树排序权重
service: default                     # 子接口默认绑定的前置服务

auth:
  type: inherit                      # 继承 project.yaml，也可覆写为专属鉴权

headers:
  - name: X-Tenant-Id
    value: "{{tenant_id}}"
    enabled: true
```

#### 5. `collections/order/create_order.http.yaml`（HTTP 接口）
```yaml
schema_version: 1
kind: http
name: 创建主订单
status: released                     # designing | developing | released | deprecated
tags: [订单中心, 核心链路]
service: default
method: POST
path: "/{{api_version}}/orders"
description: |
  创建普通或预售主订单。
  > 幂等保障：重试相同请求时请务必保持 `Idempotency-Key` 不变。

auth:
  type: inherit

# 1. 接口文档契约 (Spec)
spec:
  headers:
    - name: Idempotency-Key
      type: string
      required: true
      description: 幂等键（推荐 UUID v4）
      example: "{{$uuid}}"
  query:
    - name: channel
      type: string
      required: true
      enum: [web, ios, android, h5]
      description: 下单终端渠道
      example: web
    - name: coupon_id
      type: string
      required: false
      description: 可选优惠券 ID
  body:
    content_type: application/json
    schema:
      $ref: "../../schemas/CreateOrderReq.schema.yaml"
  responses:
    "200":
      description: 创建成功
      schema:
        type: object
        required: [order_id, pay_url]
        properties:
          order_id: { type: string, description: 订单编号 }
          pay_url:  { type: string, description: 收银台跳转链接 }
    "409":
      description: 库存不足或幂等冲突
      schema:
        $ref: "../../schemas/ApiError.schema.yaml"

# 2. 前后置流水线
pipeline:
  extract:
    - var: last_order_id
      from: body.jsonpath
      expr: "$.order_id"
  assertions:
    - name: HTTP 状态正常
      expr: "status == 200"
    - name: 延迟低于 500ms
      expr: "latency_ms < 500"

# 3. 保存的调试用例集 (Saved Cases)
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
        "quantity": 2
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
      - name: 应返回库存冲突
        expr: "status == 409"
```

#### 6. `collections/order/order_events.ws.yaml`（WebSocket 接口）
```yaml
schema_version: 1
kind: ws
name: 订单状态实时推送
status: released
tags: [订单中心, 实时流]
service: quote_ws
path: "/ws/v1/orders"
subprotocols: ["json.v1"]
description: 建立连接后先发送订阅消息，服务端实时推送订单状态变更事件。

heartbeat:
  enabled: true
  interval_ms: 15000
  mode: payload                      # ping_frame | payload
  payload: '{"op":"ping"}'

spec:
  handshake_headers:
    - name: Authorization
      type: string
      required: true
      description: 鉴权令牌
      example: "Bearer {{access_token}}"
  # 收发消息字典：send 同时充当调试发包预设，receive 自动匹配高亮下行帧
  events:
    send:
      - id: subscribe_order
        name: "订阅指定订单"
        description: 订阅单个订单的状态变更流
        format: json
        schema:
          type: object
          required: [op, order_id]
          properties:
            op: { type: string, enum: [subscribe] }
            order_id: { type: string, description: 目标订单 ID }
        example: |
          {
            "op": "subscribe",
            "order_id": "{{last_order_id}}"
          }
    receive:
      - id: order_status_changed
        name: "订单状态变更推送"
        match: '$.event == "order.status_changed"'
        description: 当支付完成或发货时服务端主动推送
        schema:
          type: object
          properties:
            event: { type: string }
            order_id: { type: string }
            status: { type: string, enum: [paid, shipped, cancelled] }
```

#### 7. `collections/ai/agent_chat.aisse.yaml`（AI SSE 接口 + MCP 联动）
```yaml
schema_version: 1
kind: aisse
name: 订单智能客服对话
status: developing
tags: [AI, Agent]
service: ai_gateway
method: POST
path: "/v1/chat/completions"
adapter: openai-chat                 # openai-chat | openai-responses | anthropic | gemini | ollama | generic
description: |
  支持深度思考链输出，并通过挂载本地 MCP Server 查询真实订单库。

auth:
  type: bearer
  token: "{{OPENAI_API_KEY}}"

# 挂载项目内 MCP Server，发包时自动注入 tools 并在收到 tool_calls 时联动执行
mcp_mounts:
  - ref: "../../mcp/postgres.mcp.yaml"
    execution_mode: confirm          # auto | confirm | manual_mock
    allowed_tools: [query_order_by_id, list_recent_orders]

spec:
  prompt_variables:
    - name: user_question
      type: string
      required: true
      description: 用户提问内容
      example: "帮我查一下订单 ORD_99 的最新物流状态"
  body_template: |
    {
      "model": "{{llm_model}}",
      "stream": true,
      "temperature": 0.2,
      "messages": [
        { "role": "system", "content": "你是严谨的订单客服助手，优先调用工具查询真实数据。" },
        { "role": "user", "content": "{{user_question}}" }
      ]
    }
  # 标杆输出示例（可用于与实时流输出做 DiffView 回归对比）
  benchmark_output: |
    已为您查询到订单 `ORD_99`，当前状态为 **已发货**。

pipeline:
  assertions:
    - name: 首字延迟低于 2 秒
      expr: "ttft_ms < 2000"

cases:
  - id: query_real_order
    name: "🔍 查询指定订单并触发 MCP 工具"
    variables:
      user_question: "帮我查一下订单 {{last_order_id}} 的状态"
```

#### 8. `mcp/postgres.mcp.yaml`（MCP Server 配置 + 离线文档快照）
```yaml
schema_version: 1
kind: mcp
name: Order Postgres MCP
status: released
tags: [MCP, Database]
description: 只读查询订单测试库的本地 MCP Server，供开发自测与 AI SSE 联动使用。

transport:
  type: stdio                        # stdio | streamable_http | sse
  command: "npx"
  args: ["-y", "@modelcontextprotocol/server-postgres", "{{POSTGRES_DSN}}"]
  cwd: "."
  env:
    NODE_ENV: "development"

# 环境变量文档（提醒团队成员在 .env.local 中配置所需密钥）
spec:
  required_env:
    - name: POSTGRES_DSN
      required: true
      secret: true
      description: 测试库只读连接串（请在 environments/.env.local 配置）
  # 离线固化快照：未启动本地服务时，在「纯文档」模式也能查阅全部工具定义
  snapshot:
    protocol_version: "2025-03-26"
    synced_at: "2026-12-19T08:00:00Z"
    tools:
      - name: query_order_by_id
        description: 根据订单编号查询订单基础信息与状态
        inputSchema:
          type: object
          required: [order_id]
          properties:
            order_id: { type: string, description: 订单编号 }

cases:
  - id: inspect_latest_order
    name: "查询最近一笔订单"
    rpc_method: "tools/call"
    tool_name: "query_order_by_id"
    arguments:
      order_id: "{{last_order_id}}"
```

#### 9. `collections/order/watch_order.grpc.yaml`（gRPC 接口）
```yaml
schema_version: 1
kind: grpc
name: 监听订单状态流
status: released
tags: [订单中心, gRPC]
service: order_grpc                  # 绑定环境中的 host:port
schema_source:
  mode: reflection                   # reflection | proto_file
  proto_file: "order/v1/order.proto" # reflection 不可用时自动回退本地 .proto
rpc:
  service_name: "order.v1.OrderService"
  method_name: "WatchOrder"
  call_type: server_streaming        # unary | server_streaming | client_streaming | bidi_streaming
description: 订阅订单状态流式事件（详细字段注释自动提取自 order.proto）。

metadata:
  - name: authorization
    value: "Bearer {{access_token}}"
    enabled: true

cases:
  - id: watch_single_order
    name: "监听单笔订单流"
    messages:
      - name: "初始监听请求"
        payload: |
          {
            "order_id": "{{last_order_id}}",
            "include_history": true
          }
```

---

## 7. 本地 SQLite 状态与历史库设计

本地非 Git 跟踪数据统一存放在系统应用数据目录（`data_dir()/wiredeck.db`），采用 WAL 模式保障并发读写零卡顿：

```sql
-- 1. 最近打开的项目列表与窗口偏好
CREATE TABLE projects_recent (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    root_path       TEXT NOT NULL UNIQUE,
    active_env      TEXT,
    last_opened_at  INTEGER NOT NULL
);

-- 2. 本地未保存调试草稿（三层隔离的核心，绝不污染磁盘 YAML）
CREATE TABLE working_drafts (
    project_id      TEXT NOT NULL,
    asset_rel_path  TEXT NOT NULL,     -- 如 "collections/order/create_order.http.yaml"
    case_id         TEXT NOT NULL,     -- "" 表示默认草稿，否则对应具体 Case ID
    draft_json      TEXT NOT NULL,     -- 临时覆盖的 URL/Headers/Query/Body/Vars
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (project_id, asset_rel_path, case_id)
);

-- 3. 运行态临时变量（后置提取器写入，按项目+环境隔离，不改写 Git 文件）
CREATE TABLE runtime_variables (
    project_id      TEXT NOT NULL,
    env_name        TEXT NOT NULL,
    var_key         TEXT NOT NULL,
    var_value       TEXT NOT NULL,
    source_asset    TEXT,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (project_id, env_name, var_key)
);

-- 4. 请求与会话执行历史快照
CREATE TABLE execution_history (
    id              TEXT PRIMARY KEY,
    project_id      TEXT,              -- NULL 表示全局 Scratchpad 记录
    asset_rel_path  TEXT,
    protocol        TEXT NOT NULL,     -- http | ws | aisse | mcp | grpc
    method_or_rpc   TEXT NOT NULL,
    target_url      TEXT NOT NULL,
    env_name        TEXT,
    status_code     INTEGER,
    status_text     TEXT,
    duration_ms     INTEGER,
    ttft_ms         INTEGER,           -- AI SSE 首字延迟
    tokens_total    INTEGER,           -- AI SSE 总 Token
    request_blob    TEXT NOT NULL,     -- 渲染后的完整请求快照 JSON
    response_blob   TEXT,              -- 响应摘要、Headers、Timing、Body/预览
    created_at      INTEGER NOT NULL
);
CREATE INDEX idx_history_project_time ON execution_history(project_id, created_at DESC);

-- 5. 流式会话帧归档（WS / AI SSE / MCP / gRPC Streaming 回放）
CREATE TABLE execution_frames (
    history_id      TEXT NOT NULL,
    seq             INTEGER NOT NULL,
    timestamp_us    INTEGER NOT NULL,
    delta_us        INTEGER NOT NULL,
    direction       TEXT NOT NULL,     -- outgoing | incoming | system
    channel         TEXT NOT NULL,
    summary         TEXT NOT NULL,
    payload_text    TEXT,
    PRIMARY KEY (history_id, seq),
    FOREIGN KEY (history_id) REFERENCES execution_history(id) ON DELETE CASCADE
);

-- 6. 桌面工作区 UI 布局与四态视图记忆
CREATE TABLE ui_state (
    project_id      TEXT PRIMARY KEY,
    dock_layout     TEXT NOT NULL,     -- <DockArea> 序列化布局 JSON
    open_tabs       TEXT NOT NULL,     -- 打开的 Tab 列表与各 Tab 四态模式 (blended|split|debug|doc)
    window_bounds   TEXT,              -- 窗口尺寸与位置
    updated_at      INTEGER NOT NULL
);
```

---

## 8. NSH 原生组件映射与全局快捷键规范

### 8.1 `nsh` (`v0.10.1`) 原生组件 1:1 映射表

直接复用 `nsh/desktop` 与 `nsh/base` 的全套原生/GPU 渲染重型组件，避免引入 WebView 或第三方臃肿 UI 框架：

| Wiredeck 模块 | 使用的 `nsh` 原生组件 / API | 关键 Props 与使用要点 |
| :--- | :--- | :--- |
| **主窗口与多项目窗口** | `nsh/desktop` `<Window>` / `Window.open` | `titleBar={{ style: "hidden" }}` + `restoreBounds`；支持同时打开多个项目窗口 |
| **一体化无边框顶栏** | `nsh/base` `<TitleBar>` | 自动避让 macOS 红绿灯/Windows 按钮，承载项目切换器、`⌘K` 搜索框、环境切换器 |
| **多标签与自由分屏** | `nsh/base` `<DockArea>` + `<ResizablePanelGroup>` | 拖拽合并/拆分标签页、左右对比请求、底部可折叠日志/终端抽屉 |
| **左侧资产与用例树** | `nsh/base` `<Tree>` + `<ContextMenu>` | 虚拟化渲染大型项目树；支持方向键导航、首字母定位、右键新建各协议/Case |
| **融合参数 KV 表格** | `nsh/base` `<DataTable>` | 根据四态模式动态切换列配置（融合模式显示 `类型/必填/说明` 列，纯调试模式隐藏） |
| **高频流式帧时间线** | `nsh/base` `<DataTable>` | 虚拟化承载数万条 WS / SSE / MCP / gRPC 帧，支持按 `channel` / `direction` 过滤 |
| **代码与 JSON 编辑器** | `nsh/base` `<Editor>` | `onCompletionRequest` 实现 `{{var}}` 与 Schema/Proto 字段补全；`diagnostics` 实时标记类型错误；`decorations` 标红未定义变量；`onHover` 浮出变量值与字段注释 |
| **AI SSE 实时流渲染** | `nsh/base` `<TextView>` + `<Collapsible>` | `<TextView markdown={...} options={{ streaming: true }} selectable />` 增量流式渲染 Markdown/公式/代码；`<Collapsible>` 承载思考链 |
| **纯文档阅读与编辑** | `nsh/base` `<TextView>` / `<RichEditor>` | 阅读态用 `<TextView>`，编辑长篇接口说明切换 `<RichEditor>` 富文本编辑 |
| **契约与回归对比** | `nsh/base` `<DiffView>` | `layout="split"` / `"unified"`，用于响应回归对比、跨环境对比、YAML 同步文档预览 |
| **MCP 子进程日志终端** | `nsh/base` `<Terminal>` | `readOnly` 模式直接接收 Rust 侧 `stdio` MCP Server 的 ANSI `stderr` 输出流 |
| **全局命令与速搜** | `nsh/base` `<Command>` | `⌘K` 唤起，支持接口直达、切换环境、粘贴 cURL 解析、一键调用 MCP Tool |
| **四态模式切换条** | `nsh/base` `<ToggleGroup>` + `<Tabs>` | 切换 `融合` / `分屏` / `纯调试` / `纯文档` 与请求子页签 |
| **全局通知与确认** | `nsh/base` `<ToastStack>` / `AlertDialog` | 契约漂移温和提示、高危操作确认、应用原生菜单栏 `Menu.setApplicationMenu` |

### 8.2 Desktop 核心快捷键矩阵（`mod` 在 macOS 为 `⌘`，Windows/Linux 为 `Ctrl`）

| 快捷键 | 动作 | 作用域 |
| :--- | :--- | :--- |
| `mod + K` | 打开全局命令面板（搜接口 / 切环境 / 粘贴 cURL / 调 MCP） | 全局 |
| `mod + Enter` | 发送请求 / 建立或断开长连接（流式协议发送当前消息） | 当前工作台 Tab |
| `mod + .` / `Esc` | 立即中止正在执行的请求或流式生成 | 当前工作台 Tab |
| `mod + 1` / `2` / `3` / `4` | 一键切换四态视图：`1:融合` / `2:分屏` / `3:纯调试` / `4:纯文档` | 当前工作台 Tab |
| `mod + S` | 保存当前 Case（纯文档模式下保存 Spec 文档） | 当前工作台 Tab |
| `mod + Shift + S` | 将草稿新增字段或实际响应结构同步至接口文档（预览 Diff） | 当前工作台 Tab |
| `mod + N` | 新建全局 Scratchpad 临时请求 | 全局 |
| `mod + Shift + N` | 在当前目录新建项目接口（弹窗选协议类型） | 全局 |
| `mod + E` | 快速呼出环境切换下拉框 | 全局 |
| `mod + \` | 在 `<DockArea>` 将当前工作区向右分屏 | 工作区 |
| `mod + D` | 打开 `<DiffView>` 对比当前响应与上次响应 / 文档示例 | 当前工作台 Tab |
| `mod + J` | 展开 / 折叠底部抽屉（控制台 / MCP Terminal / 抓包日志） | 全局 |

---

## 9. 代码工程目录规划与 Rust 技术栈选型

### 9.1 目标仓库目录结构

基于当前仓库骨架扩展后的完整工程结构：

```text
wiredeck/
├── nsh.json                        # NSH 应用配置、主题 CSS Tokens、桌面能力声明
├── tsconfig.json
├── App.tsx                         # 应用入口：窗口挂载、主题加载、菜单与全局快捷键注册
├── docs/
│   └── ARCHITECTURE.md             # 本文档（系统架构与 YAML 规范）
├── src/                            # TSX 前端模块（运行于 LLRT）
│   ├── state/                      # 基于 nsh signal() 的响应式状态中心
│   │   ├── project.ts              # 当前项目、资产树索引、Git 热重载状态
│   │   ├── env.ts                  # 环境列表、活跃环境、四层变量解析缓存
│   │   ├── workbench.ts            # Tab 状态、四态视图模式、Working Draft 同步
│   │   └── sessions.ts             # 长连接 StreamSession 生命周期与 16ms 拉取循环
│   ├── shell/                      # M10 桌面外壳
│   │   ├── TitleBar.tsx            # 一体化顶栏（项目切换 / ⌘K / 环境切换）
│   │   ├── ActivityBar.tsx         # 左侧活动图标栏
│   │   ├── CommandPalette.tsx      # ⌘K 全局命令面板 (<Command>)
│   │   └── BottomDrawer.tsx        # 底部日志 / MCP Terminal / 抓包抽屉
│   ├── explorer/                   # M1 & M3 左侧资产面板
│   │   ├── CollectionTree.tsx      # 多协议接口与 Cases 树 (<Tree>)
│   │   ├── SchemaExplorer.tsx      # 公共数据模型管理树
│   │   ├── HistoryPanel.tsx        # 本地 SQLite 历史列表
│   │   └── RunnerPanel.tsx         # M7 批量集合测试面板
│   ├── workbench/                  # M4 调试 × 文档四态工作台容器
│   │   ├── EndpointTab.tsx         # 四态分发器 (Blended / Split / ZenDebug / DocStudio)
│   │   ├── ModeSwitcher.tsx        # 四态切换条与三层状态操作栏 (Draft / Save Case / Sync Spec)
│   │   ├── BlendedView.tsx         # 融合模式编排
│   │   ├── SplitView.tsx           # 左右分屏对照编排
│   │   └── DocStudioView.tsx       # 纯文档阅读与可视化设计视图
│   ├── editors/                    # 共享编辑控件
│   │   ├── UnifiedKvTable.tsx      # 调试列 + 文档列可切换的 <DataTable>
│   │   ├── SmartCodeEditor.tsx     # 集成 {{var}} + Schema/Proto 补全与诊断的 <Editor>
│   │   ├── SchemaDesigner.tsx      # 可视化 JSON Schema 树编辑器
│   │   └── EnvManagerModal.tsx     # 环境、多服务 URL 与 .env.local 密钥管理弹窗
│   ├── protocols/                  # M5 五大协议专属交互视图
│   │   ├── http/                   # HttpUrlBar, BodyEditor, AuthEditor, TimingWaterfall
│   │   ├── ws/                     # WsConnectBar, MessagePresets, FrameDecoder
│   │   ├── aisse/                  # AiStreamRenderer (<TextView>), ThinkingBlock, ToolCallCard, McpMountBar
│   │   ├── mcp/                    # McpTransportBar, ToolsSchemaForm, ResourcesView, McpTerminal
│   │   └── grpc/                   # GrpcMethodPicker, MetadataTable, ProtoHoverProvider
│   └── inspectors/                 # M8 检视与对比面板
│       ├── FrameTimeline.tsx       # 统一虚拟化流式帧列表 (<DataTable>)
│       ├── ContractDriftBar.tsx    # 响应契约偏离检测条与一键回写预览
│       └── DiffModal.tsx           # 全能对比弹窗 (<DiffView>)
└── ext/
    └── wiredeck-native/            # Rust 核心引擎 (nshm 原生模块)
        ├── Cargo.toml
        └── src/
            ├── lib.rs              # #[native_module("wiredeck-native")] 导出模块与 #[class]
            ├── model/              # 统一协议、YAML 规范、UnaryResult、WireFrame 数据结构
            ├── workspace/          # 项目目录扫描、YAML 无损读写、notify 文件监听
            ├── env/                # 多服务 URL 解析、四层变量合并、.env.local & keyring
            ├── schema/             # $ref 解析器、JSON Schema 校验、响应反推与契约 Diff
            ├── engine/             # 五大协议核心客户端与 StreamSession 16ms 合并器
            │   ├── mod.rs
            │   ├── session.rs      # 统一 StreamSession (环形缓冲 + Coalescer + Cancel)
            │   ├── http.rs
            │   ├── ws.rs
            │   ├── aisse.rs
            │   ├── mcp.rs
            │   └── grpc.rs
            ├── pipeline/           # {{var}} 渲染、JSONPath 提取与断言、rquickjs 沙箱、Runner
            ├── interop/            # OpenAPI 增量合并、Postman/Apifox/cURL 导入、代码生成
            └── history/            # rusqlite 数据库迁移、Draft / RuntimeVar / History / Frame CRUD
```

### 9.2 Rust 核心依赖选型清单（`ext/wiredeck-native/Cargo.toml`）

| 职责领域 | 推荐 Crate | 选型理由 |
| :--- | :--- | :--- |
| **NSH 绑定层** | `nsh-core = "0.10.1"`, `nsh-base = "0.10.1"` | 与项目当前 `nsh` 版本保持严格一致 |
| **异步运行时** | `tokio`, `tokio-util` (`CancellationToken`) | 统一管理网络 I/O、超时、任务取消与 MCP 子进程 |
| **HTTP / TLS / 代理** | `hyper`, `hyper-util`, `rustls`, `tokio-rustls`, `tokio-socks` | 精细埋点 DNS/TCP/TLS/TTFB 五段耗时、自签名与 mTLS 支持 |
| **WebSocket** | `tokio-tungstenite` | 完整控制握手头、Ping/Pong 帧与二进制载荷 |
| **AI SSE 解析** | `eventsource-stream`（或手写零拷贝行解析器） | 极低开销流式解析标准 SSE 并无缝喂给各 LLM 语义适配器 |
| **gRPC 与 Protobuf** | `tonic`, `protox`, `prost`, `prost-reflect` | **纯 Rust 免装 `protoc`**，原生支持 Reflection 与动态 JSON↔Proto 转码 |
| **序列化与 YAML** | `serde`, `serde_json`, `serde_yaml_ng` | 强类型 YAML/JSON 模型序列化与反序列化 |
| **Schema 与提取** | `jsonschema`, `serde_json_path`, `regex` | 本地高速契约校验、响应偏离检测与零代码 JSONPath 变量提取 |
| **JS 脚本沙箱** | `rquickjs` | 极小体积内嵌 QuickJS 沙箱，支持 Pre/Post 脚本与 `pm.*` 兼容层 |
| **本地数据库与监听** | `rusqlite` (`bundled`), `notify`, `keyring` | 零外部依赖 SQLite WAL 持久化、磁盘热重载与系统级密钥保护 |

---

## 10. 分阶段研发路线图

### Phase 1：Desktop 核心骨架 + 项目/环境 + HTTP & AI SSE（MVP 闭环）
- **桌面工作台壳**：实现 `<TitleBar>` + `<Tree>` + `<DockArea>` + `⌘K` 全局命令面板 + 深浅色主题切换。
- **项目与环境引擎**：完成 `project.yaml` / `environments/*.yaml` / `.env.local` 读写、多前置 Service URL 联动、四层变量替换、`{{var}}` 补全与悬浮预览，以及 SQLite `working_drafts` 三层隔离。
- **四态工作台核心**：跑通 `融合 / 分屏 / 纯调试 / 纯文档` 一键切换、融合 KV 参数表与 `Schema` 校验/响应契约偏离检测。
- **首批两大协议**：
  - 完整 **HTTP / REST** 引擎（五段耗时瀑布、各类 Body/Auth、cURL 粘贴解析）。
  - 完整 **AI SSE** 引擎（16ms 帧合并推流、`<TextView streaming>`、Thinking 折叠、TTFT/TPS 遥测）。
- **验收标准**：打开任意本地 YAML 项目目录即可流畅完成日常 HTTP 联调与大模型流式接口调试，冷启动 `< 80ms`，日常发包不污染 `git status`。

### Phase 2：统一流式框架 + WebSocket + MCP 调试器 + `AI × MCP` 闭环
- **统一流式底座**：落盘 `StreamSession` + 虚拟化 `<DataTable>` 帧时间线与历史帧回放。
- **WebSocket 引擎**：自定义握手头、文档事件字典即发包预设、定时心跳、Hex/JSON 解码。
- **MCP 调试器**：支持 `stdio`（接 `<Terminal readOnly>` 看 `stderr`）与 `Streamable HTTP` / `SSE`，实现 Tools Schema 自动表单、离线文档快照与 `mcpServers` 一键导入。
- **`AI SSE × MCP` 联调闭环**：在 AI SSE 请求挂载项目内 MCP Server，打通自动注入工具、实时拦截 `tool_calls` 并执行回填续写全流程。

### Phase 3：gRPC 免编译引擎 + 脚本沙箱 + 批量集合测试
- **gRPC 全能力**：集成 `protox` + `prost-reflect` + `tonic`，支持 Server Reflection、`.proto` 监听、字段注释悬停补全及 Unary / Server / Client / Bidi 四种模式。
- **流水线与脚本**：上线声明式提取/断言引擎 + `rquickjs` 隔离 JS 脚本沙箱（含 `wd.*` 与 `pm.*` 兼容层）。
- **Collection Runner**：支持目录级串行/并发用例编排、CSV/JSON 数据驱动与聚合报告。

### Phase 4：生态互操作 + 文档导出 + 独立 CLI
- **无痛迁移**：OpenAPI 3.0/3.1 增量同步合并（不覆盖已有 Cases）、Postman v2.1 / Apifox 导入。
- **导出与代码生成**：离线单文件 HTML / Markdown 文档导出、多语言请求代码生成。
- **CI/CD 命令行**：将 Rust 核心引擎独立编译为 `wiredeck-cli`，支持在 CI 流水线直接运行项目 YAML 集合与断言回归。

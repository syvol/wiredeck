<div align="center">

<img src="assets/icon.png" width="108" alt="Wiredeck app icon" />

# Wiredeck

**English** · [简体中文](README.zh-CN.md)

**A local-first desktop client for debugging APIs**

Inspect HTTP, WebSocket, gRPC, AI SSE, and MCP traffic in one workspace.<br />
Commit API definitions alongside your code. Keep drafts and request history on your machine.

[![GitHub Release](https://img.shields.io/github/v/release/syvol/wiredeck?style=flat-square&color=047857&label=Release)](https://github.com/syvol/wiredeck/releases/latest)
[![CI](https://github.com/syvol/wiredeck/actions/workflows/ci.yml/badge.svg)](https://github.com/syvol/wiredeck/actions/workflows/ci.yml)
[![Rust + NSH](https://img.shields.io/badge/Rust_%2B_NSH-Desktop-334155?style=flat-square)](https://nsh.dev/)

**[Download](https://github.com/syvol/wiredeck/releases/latest)** · [Quick start](#quick-start) · [Protocols](#protocols) · [Run from source](#run-from-source) · [Report an issue](https://github.com/syvol/wiredeck/issues)

</div>

---

## Quick start

Choose the installer for your system from [GitHub Releases](https://github.com/syvol/wiredeck/releases/latest).

| macOS | Windows | Linux |
| :--- | :--- | :--- |
| Apple silicon | x64 | x64 / ARM64 |
| Open the `.dmg` and drag Wiredeck into Applications. | Run the `-setup.exe` installer. | Install the `.deb` or run the `.AppImage`. AppImage requires GTK 4. |

**Send your first request without creating a project.** Paste this command into the quick request bar on the home screen and press Enter:

```sh
curl 'https://httpbin.org/get?from=wiredeck' -H 'Accept: application/json'
```

Look for `args.from` in the response body. Its value should be `wiredeck`. Open **Timing & TLS** to see how long it took to connect, receive the first byte, and download the body.

> [!TIP]
> Already have an OpenAPI document or a Postman collection? Import it to get started. To compare two requests, open them side by side and change a parameter in one tab.

## Protocols

| Protocol | What you can do | What you can inspect |
| :--- | :--- | :--- |
| **HTTP** | Send REST and GraphQL requests, configure auth, extract variables, and run assertions. | Response body, headers, five-stage timing, TLS, and contract differences |
| **WebSocket** | Open a persistent connection and exchange messages. | Incoming and outgoing frames, payloads, and time between frames |
| **gRPC** | Select an RPC from local `.proto` files or server reflection and make unary or streaming calls. | Messages, headers, trailers, and gRPC status |
| **AI SSE** | Test streaming endpoints from OpenAI-compatible providers, Anthropic, Gemini, and Ollama. | Rendered output, raw events, HTTP error bodies, time to first token, and tokens per second |
| **MCP** | Connect over stdio or Streamable HTTP, discover tools, and call them. | Tool arguments, results, and local process logs |

### AI SSE × MCP: Trace a tool call

Suppose a model needs to look up an order. Test the tool on its own first, then let the model call it. This helps isolate failures in the model request, the generated arguments, or the tool itself.

1. **Test the tool.** Connect to your MCP server and call `query_order_by_id` with a test order ID.
2. **Attach the server.** Select it in the MCP tab of an AI SSE request. Wiredeck adds the tool definitions to the request body.
3. **Review the call.** When the model returns `tool_calls`, inspect the arguments. Run the tool or supply a mock result to continue the conversation.
4. **Diagnose errors.** For a `401`, check the HTTP headers and raw body. For a `200` with no visible output, compare the raw SSE events with the rendered response.

<details>
<summary><strong>Example: Configure an OpenAI-compatible streaming request</strong></summary>

Add the gateway to `services` in your active environment:

```yaml
services:
  ai_gateway: https://api.openai.com
```

Set `OPENAI_API_KEY` in the project's `environments/.env.local`, then create an **AI SSE** request:

| Setting | Value |
| :--- | :--- |
| Adapter | `openai-chat` |
| Service | `ai_gateway` |
| Method and path | `POST /v1/chat/completions` |
| Header | `Authorization: Bearer {{OPENAI_API_KEY}}` |

```json
{
  "model": "gpt-4o-mini",
  "stream": true,
  "messages": [
    { "role": "user", "content": "What's the status of order ORD_2026_001?" }
  ]
}
```

Choose a `model` your gateway supports. To look up a real order, attach a tool that can access it.

**Note:** An absolute URL overrides the environment's service address. Use a relative path to switch gateways with the environment, and check the resolved URL below the address bar before sending.

</details>

## Manage APIs with Git

A Wiredeck project is a directory. Here's part of the sample project:

```text
payment-api/
├── project.yaml                       # Project settings and shared auth
├── collections/
│   ├── order/create_order.http.yaml   # HTTP endpoint
│   └── ai/agent_chat.aisse.yaml       # Model request and attached tools
├── environments/
│   ├── local.yaml                     # Local services and network settings
│   └── .env.local                     # Private variables, excluded from Git
└── mcp/order_tools.mcp.yaml           # MCP server definition
```

**While debugging**, view the request and documentation together, side by side, or separately. Wiredeck stores drafts and request history in local SQLite, so trying a new parameter doesn't change the shared API definition.

**When sharing changes**, sync the edits you want to keep to the API documentation and review the YAML diff in Git. Reference secrets as `{{VARIABLE_NAME}}` in shared files. Before committing, verify that `.gitignore` excludes `environments/.env.local`.

## Run from source

Install [Rust](https://rustup.rs/) and the [NSH CLI](https://nsh.dev/docs/installation/). Match the CLI version to the `nsh-core` version in [Cargo.lock](ext/wiredeck-native/Cargo.lock).

```sh
git clone https://github.com/syvol/wiredeck.git
cd wiredeck
nsh run
```

TSX changes reload in place. When you edit the Rust extension, NSH rebuilds and restarts the app.

<details>
<summary><strong>CLI: Run collections and export documentation</strong></summary>

`wiredeck-cli` shares its Rust core with the desktop app. Run these commands from the repository root, replacing `../payment-api` with your project directory:

```sh
cargo build --manifest-path ext/wiredeck-native/Cargo.toml --bin wiredeck-cli

# Run HTTP and gRPC cases in the local environment and print a JSON report
ext/wiredeck-native/target/debug/wiredeck-cli run ../payment-api --env local --cases --json

# Export API documentation as Markdown
ext/wiredeck-native/target/debug/wiredeck-cli export ../payment-api --format markdown --out api.md
```

If you set `CARGO_TARGET_DIR`, use `debug/wiredeck-cli` under that directory instead.

</details>

<details>
<summary><strong>Development: Check, test, and package</strong></summary>

```sh
nsh check                                              # Check Rust and TSX
nsh test                                               # Run headless app tests
cargo test --manifest-path ext/wiredeck-native/Cargo.toml --lib
python3 scripts/package.py build                       # Package for the host platform
```

Local packaging requires Python 3.11+. See the [packaging guide](docs/PACKAGING.md) (in Chinese) for platform dependencies, signing, and releases.

</details>

---

<div align="center">

[Architecture & YAML reference (中文)](docs/ARCHITECTURE.md) · [Packaging & updates (中文)](docs/PACKAGING.md) · [Releases](https://github.com/syvol/wiredeck/releases) · [Report an issue](https://github.com/syvol/wiredeck/issues)

</div>

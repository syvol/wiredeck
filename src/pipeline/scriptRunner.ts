//! Pre-request and Post-response JavaScript script runner executing inside LLRT.
//! Supports Wiredeck's native `wd.*` API plus Postman-compatible `pm.*` helpers.

import type { AssertionResult, EndpointDoc, UnaryResult } from "wiredeck-native";

export interface ScriptExecutionOutput {
  logs: string[];
  updatedVars: Record<string, string>;
  assertions: AssertionResult[];
  error?: string;
}

export function runUserScript(
  code: string,
  phase: "pre" | "post",
  envVars: Record<string, string>,
  endpoint: EndpointDoc,
  response?: UnaryResult | null,
): ScriptExecutionOutput {
  const trimmed = code.trim();
  if (!trimmed) {
    return { logs: [], updatedVars: {}, assertions: [] };
  }

  const logs: string[] = [];
  const updatedVars: Record<string, string> = {};
  const assertions: AssertionResult[] = [];
  const varsSnapshot: Record<string, string> = { ...envVars };

  const logFn = (...args: unknown[]) => {
    const line = args
      .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
      .join(" ");
    logs.push(`[${phase}] ${line}`);
  };

  const envApi = {
    get: (key: string) => varsSnapshot[key] ?? "",
    set: (key: string, value: unknown) => {
      const s = String(value ?? "");
      varsSnapshot[key] = s;
      updatedVars[key] = s;
    },
    unset: (key: string) => {
      delete varsSnapshot[key];
      updatedVars[key] = "";
    },
  };

  const parsedRespJson = (() => {
    if (!response?.body) return null;
    try {
      return JSON.parse(response.body);
    } catch {
      return null;
    }
  })();

  const testFn = (name: string, fn: () => void) => {
    try {
      fn();
      assertions.push({
        name,
        expr: `script: ${name}`,
        passed: true,
        actualValue: "ok",
        message: "PASS",
      });
    } catch (err) {
      assertions.push({
        name,
        expr: `script: ${name}`,
        passed: false,
        actualValue: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const assertFn = (cond: unknown, msg?: string) => {
    if (!cond) {
      throw new Error(msg || "Assertion failed");
    }
  };

  const wd = {
    env: envApi,
    req: endpoint,
    res: response
      ? {
          status: response.statusCode ?? 0,
          statusText: response.statusText ?? "",
          body: response.body ?? "",
          headers: Object.fromEntries(
            (response.headers ?? []).map((h) => [h.key ?? "", h.value ?? ""]),
          ),
          json: () => parsedRespJson,
        }
      : null,
    test: testFn,
    assert: assertFn,
    log: logFn,
  };

  const pm = {
    environment: envApi,
    variables: envApi,
    request: endpoint,
    response: response
      ? {
          code: response.statusCode ?? 0,
          status: response.statusText ?? "",
          text: () => response.body ?? "",
          json: () => parsedRespJson,
          headers: {
            get: (name: string) =>
              (response.headers ?? []).find(
                (h) => (h.key ?? "").toLowerCase() === name.toLowerCase(),
              )?.value ?? "",
          },
        }
      : null,
    test: testFn,
    expect: (actual: unknown) => ({
      to: {
        eql: (expected: unknown) =>
          assertFn(actual === expected, `Expected ${String(actual)} === ${String(expected)}`),
        equal: (expected: unknown) =>
          assertFn(actual === expected, `Expected ${String(actual)} === ${String(expected)}`),
        include: (needle: string) =>
          assertFn(
            String(actual ?? "").includes(needle),
            `Expected "${String(actual)}" to include "${needle}"`,
          ),
        be: {
          below: (limit: number) =>
            assertFn(Number(actual) < limit, `Expected ${String(actual)} < ${limit}`),
          above: (limit: number) =>
            assertFn(Number(actual) > limit, `Expected ${String(actual)} > ${limit}`),
        },
      },
    }),
  };

  const sandboxConsole = {
    log: logFn,
    info: logFn,
    warn: (...a: unknown[]) => logFn("WARN:", ...a),
    error: (...a: unknown[]) => logFn("ERROR:", ...a),
  };

  try {
    const fn = new Function("wd", "pm", "console", `"use strict";\n${trimmed}`);
    fn(wd, pm, sandboxConsole);
    return { logs, updatedVars, assertions };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logs.push(`[${phase}:error] ${message}`);
    return { logs, updatedVars, assertions, error: message };
  }
}

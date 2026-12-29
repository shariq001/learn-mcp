import { useCallback, useState } from "react";
import {
  useApp,
  useDocumentTheme,
  useHostFonts,
  useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";

export interface ToolResultPayload {
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

function extractStructured<T>(result: ToolResultPayload | null): T | null {
  if (!result) return null;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as T;
  }
  const text = result.content?.find((item) => item.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function extractErrorMessage(result: ToolResultPayload | null): string | null {
  if (!result?.isError) return null;
  const text = result.content?.find((item) => item.type === "text")?.text;
  return text ?? "Tool call failed.";
}

export function useMcpWidget<TData, TInput = Record<string, unknown>>(appName: string) {
  const [data, setData] = useState<TData | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [toolInput, setToolInput] = useState<TInput | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: appName, version: "0.1.0" },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolinput = (params) => {
        if (params?.arguments && typeof params.arguments === "object") {
          setToolInput(params.arguments as TInput);
        }
      };
      instance.ontoolresult = (result) => {
        const payload = result as ToolResultPayload;
        const errMsg = extractErrorMessage(payload);
        if (errMsg) {
          setToolError(errMsg);
          return;
        }
        setToolError(null);
        const parsed = extractStructured<TData>(payload);
        if (parsed) {
          setData(parsed);
        }
      };
    },
  });

  useHostStyleVariables(app, app?.getHostContext());
  useHostFonts(app, app?.getHostContext());
  const theme = useDocumentTheme();

  const callTool = useCallback(
    async <TResp = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ data: TResp | null; error: string | null }> => {
      if (!app) {
        return { data: null, error: "Widget is not connected to host yet." };
      }
      const res = (await app.callServerTool({
        name,
        arguments: args,
      })) as ToolResultPayload;
      const errMsg = extractErrorMessage(res);
      if (errMsg) {
        return { data: null, error: errMsg };
      }
      return { data: extractStructured<TResp>(res), error: null };
    },
    [app],
  );

  const sendMessage = useCallback(
    async (text: string) => {
      if (!app) return;
      await app.sendMessage({
        role: "user",
        content: [{ type: "text", text }],
      });
    },
    [app],
  );

  const safeInsets = app?.getHostContext()?.safeAreaInsets;

  return {
    app,
    isConnected,
    connectionError: error,
    theme,
    data,
    setData,
    toolError,
    setToolError,
    toolInput,
    callTool,
    sendMessage,
    safeInsets,
  };
}

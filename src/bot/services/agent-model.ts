import { createXai, type XaiLanguageModelResponsesOptions } from "@ai-sdk/xai";
import { getGrokToken, invalidateGrokToken } from "./grok-token";
import { scopedFetch } from "../transport";

export const agentProviderOptions = {
  xai: {
    store: false,
    reasoningEffort: "low",
    parallelToolCalls: false,
  } satisfies XaiLanguageModelResponsesOptions,
};

export function createAgentModel() {
  const xai = createXai({
    apiKey: async () => {
      const token = await getGrokToken("conversation-agent").catch(() => null);
      if (!token) throw new Error("Grok connection unavailable");
      return token;
    },
    fetch: async (input, init) => {
      const response = await scopedFetch(input, init);
      if (response.status === 401) {
        const token = new Headers(init?.headers)
          .get("Authorization")
          ?.replace(/^Bearer /i, "");
        if (token) invalidateGrokToken(token);
      }
      return response;
    },
  });
  return xai.responses("grok-4.7");
}

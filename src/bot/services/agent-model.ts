import { createXai, type XaiLanguageModelResponsesOptions } from "@ai-sdk/xai";
import { getToken } from "@vercel/connect";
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
      const token = await getToken("grok/fortnite-collect-bot", {
        subject: { type: "app" },
      }).catch(() => null);
      if (!token) throw new Error("Grok connection unavailable");
      return token;
    },
    fetch: scopedFetch,
  });
  return xai.responses("grok-4.7");
}

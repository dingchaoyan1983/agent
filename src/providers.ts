export const providers = {
  dmxapi: {
    name: "DMX API",
    package: "aisdk:@ai-sdk/openai-compatible",
    settings: {
      baseURL: "https://www.dmxapi.cn/v1",
      apiKey: "{env:DMXAPI_API_KEY}",
    },
    models: {
      "deepseek-v4.1-flash-1017": {
        name: "deepseek-v4.1-flash-1017",
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        limit: { context: 1024000, output: 4096 },
      },
    },
  },
};

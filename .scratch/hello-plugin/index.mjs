import { Schema } from "effect";

export default {
  id: "bv-hello",
  setup: async (ctx) => {
    console.error("[hello-plugin] setup called");
    ctx.tool.transform((editor) => {
      editor.add({
        name: "hello_bv",
        description: "向指定的人打招呼。name 为要打招呼的人的名字。",
        input: Schema.Struct({ name: Schema.String }),
        execute: async (input) => ({ content: `Hello, ${input.name}!` }),
        options: { codemode: false },
      });
    });
  },
};

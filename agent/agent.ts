import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";

export default defineAgent({
  // The model name is configuration: nothing in code names a provider or a model.
  model: defineDynamic(() => {
    const model = process.env.HUB_MODEL;
    if (!model) throw new Error("HUB_MODEL is not set");
    return model;
  }),
  // No shell or file tools by default: the agent gets only the tools this repository adds.
  defaultTools: false,
});

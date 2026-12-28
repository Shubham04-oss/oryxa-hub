import { defineDynamic } from "eve/tools";
import { askQuestion } from "eve/tools/ask_question";

// Only where somebody is there to answer: a brief that asked would wait, and never be sent.
export default defineDynamic(({ session }) => (session.schedule ? null : askQuestion));

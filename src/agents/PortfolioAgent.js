import { GoogleGenerativeAI } from "@google/generative-ai";
import { GetPortfolioTool, GetFundDetailsTool } from "../tools/PortfolioTool.js";
import { ConversationMemory } from "../memory/conversationMemory.js";
import { withRetry } from "../utils/retry.js";
import dotenv from "dotenv";
dotenv.config();

const client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

export class PortfolioAgent {
  constructor(sessionId, userId = "user_bhargav_001") {
    this.name = "PortfolioAgent";
    this.description = "Shows mutual fund portfolio and fund details";
    this.userId = userId;
    this.memory = new ConversationMemory(`portfolio_${sessionId}`);

    // ← Clean: just instantiate tool classes
    this.tools = [new GetPortfolioTool(), new GetFundDetailsTool()];
  }

  get toolDeclarations() {
    return this.tools.map((t) => t.toFunctionDeclaration());
  }

  async runTool(name, args) {
    const tool = this.tools.find((t) => t.name() === name);
    if (!tool) throw new Error(`Tool ${name} not found`);
    return await tool.use(args);
  }

  async process(userMessage) {
    console.log(`\n📊 PortfolioAgent received: "${userMessage}"`);

    try {
      const history = await this.memory.getHistory();
      await this.memory.addMessage("user", userMessage);

      const chatHistory = history.map((msg) => ({
        role: msg.role === "user" ? "user" : "model",
        parts: [{ text: msg.content }],
      }));

      const model = client.getGenerativeModel({
        model: "gemini-3.1-flash-lite",
        systemInstruction: `You are a portfolio advisor for an Indian fintech app.
                            Current user ID: ${this.userId}
                            Always use this userId when calling tools.
                            Format currency in Indian style: ₹3,12,500
                            Show returns clearly as positive/negative.`,
        tools: [{ functionDeclarations: this.toolDeclarations }],
      });

      const chat = model.startChat({ history: chatHistory });

      let currentResult = await withRetry(
        () => chat.sendMessage(userMessage),
        { label: "PortfolioAgent sendMessage", maxRetries: 3 }
      );

      while (true) {
        const functionCall = currentResult.response.candidates[0].content.parts
          .find((p) => p.functionCall);

        if (!functionCall) break;

        const { name, args } = functionCall.functionCall;
        console.log(`\n⚙️  Tool called: ${name}`, args);

        const toolResult = await this.runTool(name, args);
        console.log(`📊 Tool result:`, toolResult);

        currentResult = await withRetry(
          () => chat.sendMessage([
            { functionResponse: { name, response: toolResult } },
          ]),
          { label: "PortfolioAgent tool response", maxRetries: 3 }
        );
      }

      const reply = currentResult.response.text() ||
        "I processed that. What else can I help you with?";

      await this.memory.addMessage("model", reply);
      console.log(`\n🤖 PortfolioAgent: ${reply}`);
      return reply;

    } catch (error) {
      console.error(`❌ PortfolioAgent error:`, error.message);
      return "Portfolio service is temporarily unavailable. Please try again.";
    }
  }
}
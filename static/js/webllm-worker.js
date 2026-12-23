import { WebWorkerMLCEngineHandler } from '../vendor/webllm/web-llm.js';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = msg => handler.onmessage(msg);

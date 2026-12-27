import fs from 'node:fs';
import { serverPath } from './paths.js';

const file = process.env.DEBATE_SECRETS_FILE || serverPath('secrets.json');
const localSecrets = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};

function getSecret(name: string): string {
  return process.env[name] ?? localSecrets[name] ?? '';
}

export const config = {
  dashscopeApiKey: getSecret('DASHSCOPE_API_KEY'),

  // 可选：自定义 DashScope Base URL（一般不需要改）
  dashscopeBaseUrl: getSecret('DASHSCOPE_BASE_URL') || 'https://dashscope.aliyuncs.com',

  // 本地后端端口
  port: Number(getSecret('PORT') || 8787),

  // PaddleOCR（异步 Jobs API）

  paddleOcr: {
    jobUrl: getSecret('PADDLEOCR_JOB_URL') || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs',
    token: getSecret('PADDLEOCR_TOKEN'),
    model: getSecret('PADDLEOCR_MODEL') || 'PaddleOCR-VL-1.5',
    optionalPayload: {
      useDocOrientationClassify: (getSecret('PADDLEOCR_USE_DOC_ORIENTATION_CLASSIFY') || 'false') === 'true',
      useDocUnwarping: (getSecret('PADDLEOCR_USE_DOC_UNWARPING') || 'false') === 'true',
      useChartRecognition: (getSecret('PADDLEOCR_USE_CHART_RECOGNITION') || 'false') === 'true',
    },
    pollIntervalMs: Number(getSecret('PADDLEOCR_POLL_INTERVAL_MS') || 5000),
  },

  kb: {
    uploadMaxBytes: Number(getSecret('KB_UPLOAD_MAX_MB') || 100) * 1024 * 1024,
  },
};

export function requireDashScopeApiKey(): string {
  if (!config.dashscopeApiKey) {
    throw new Error('Missing DASHSCOPE_API_KEY');
  }
  return config.dashscopeApiKey;
}

export function requirePaddleOcrToken(): string {
  if (!config.paddleOcr.token) {
    throw new Error('Missing PADDLEOCR_TOKEN');
  }
  return config.paddleOcr.token;
}



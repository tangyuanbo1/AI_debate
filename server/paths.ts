import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 源码和编译后的入口共用配置、账号和业务数据。
const here = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
export const serverDir = path.basename(here) === 'dist' ? path.dirname(here) : here;
export const privateDir = path.resolve(process.env.DEBATE_PRIVATE_DIR || path.join(serverDir, 'private'));

export function serverPath(...parts: string[]): string {
  if (parts[0] === 'data' && process.env.DEBATE_DATA_DIR) {
    return path.resolve(process.env.DEBATE_DATA_DIR, ...parts.slice(1));
  }
  return path.join(serverDir, ...parts);
}




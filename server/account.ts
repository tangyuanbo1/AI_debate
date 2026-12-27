import { randomBytes } from 'node:crypto';
import { saveAccount, validName } from './password.js';
import { db } from './database.js';

const [action, name] = process.argv.slice(2);
if (action === 'list') {
  console.table(db.prepare('SELECT name FROM accounts ORDER BY name').all());
} else if (action === 'usage') {
  console.table(db.prepare(`SELECT date(at/1000,'unixepoch','+8 hours') AS day,
    name, kind, sum(units) AS total FROM usage GROUP BY day,name,kind ORDER BY day DESC`).all());
} else if (name && validName.test(name) && ['add','reset','delete'].includes(action)) {
  if (action === 'delete') {
    console.log(db.prepare('DELETE FROM accounts WHERE name=?').run(name).changes ? '已删除账号' : '账号不存在');
  } else {
    if (!process.stdout.isTTY) throw Error('请在交互终端创建或重置账号，避免密码写入日志');
    const password = randomBytes(18).toString('base64url');
    await saveAccount(name, password, action === 'reset');
    console.log('请保存新密码，仅在此显示一次。\n账号 %s\n密码 %s', name, password);
  }
} else {
  console.error('npm run account -- add|reset|delete 用户名（1-40 位英文字母、数字、点、短横线或下划线）\n也可使用 list 或 usage');
  process.exitCode = 1;
}
db.close();

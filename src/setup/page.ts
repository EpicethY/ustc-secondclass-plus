/**
 * 本机首次配置页面（仅监听 127.0.0.1，带一次性令牌）。
 *
 * 打开 → 填学号密码 → 服务端当场做一次 CAS 登录校验 → 成功就只保存 token（不存密码），
 * 页面显示成功并可自动关闭。密码只用于这一次请求，不落盘、不打日志。
 */

export interface SetupPageOptions {
  token: string;
  /** 已配置时用于展示当前学号（脱敏） */
  currentUser?: string;
}

export function renderSetupPage(options: SetupPageOptions): string {
  const token = options.token.replace(/[^a-zA-Z0-9_-]/g, '');
  const current = options.currentUser ? maskUser(options.currentUser) : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SecondClass+ · 首次配置</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    font: 15px/1.6 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #0f1115; color: #e8eaed;
  }
  .card { width: min(92vw, 420px); background: #171a21; border: 1px solid #262b36; border-radius: 14px; padding: 26px 24px; }
  h1 { margin: 0 0 6px; font-size: 19px; }
  p.sub { margin: 0 0 20px; color: #98a2b3; font-size: 13px; }
  label { display: block; font-size: 13px; color: #b8c0cc; margin: 14px 0 6px; }
  input {
    width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid #2c323d;
    background: #0f1218; color: #e8eaed; font-size: 15px; outline: none;
  }
  input:focus { border-color: #4c8dff; box-shadow: 0 0 0 3px rgba(76,141,255,.15); }
  button {
    margin-top: 20px; width: 100%; padding: 11px; border: 0; border-radius: 9px;
    background: #4c8dff; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer;
  }
  button:disabled { opacity: .55; cursor: default; }
  .msg { margin-top: 14px; font-size: 13px; min-height: 20px; }
  .msg.err { color: #ff7b72; }
  .msg.ok { color: #4ade80; }
  .hint { margin-top: 18px; padding-top: 14px; border-top: 1px solid #262b36; color: #7d8794; font-size: 12px; }
  .hint code { background: #0f1218; padding: 1px 5px; border-radius: 5px; }
  .done { text-align: center; }
  .done .big { font-size: 40px; margin-bottom: 6px; }
</style>
</head>
<body>
  <div class="card" id="card">
    <h1>SecondClass+ 首次配置</h1>
    <p class="sub">填一次学号密码即可，之后启动会自动读取。密码只用于登录校验，不会保存到网页或日志。</p>
    ${current ? `<p class="sub">当前已配置：${current}（重新填写会覆盖）</p>` : ''}
    <form id="form">
      <label for="u">学号 / GID</label>
      <input id="u" name="username" autocomplete="username" inputmode="text" placeholder="例如 PB21000000" required>
      <label for="p">统一身份认证密码</label>
      <input id="p" name="password" type="password" autocomplete="current-password" required>
      <button id="btn" type="submit">登录并保存</button>
      <div class="msg" id="msg"></div>
    </form>
    <div class="hint">
      登录态保存位置：<code>~/.secondclass/token.json</code>（权限 600，不含密码）。<br>
      想改用环境变量，可在 <code>.env</code> 里填写 <code>YOUTH_USERNAME</code> / <code>YOUTH_PASSWORD</code>。
    </div>
  </div>
<script>
  var SETUP_TOKEN = ${JSON.stringify(token)};
  var form = document.getElementById('form');
  var btn = document.getElementById('btn');
  var msg = document.getElementById('msg');

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var username = document.getElementById('u').value.trim();
    var password = document.getElementById('p').value;
    if (!username || !password) return;
    btn.disabled = true;
    msg.className = 'msg';
    msg.textContent = '正在登录青春科大…';
    try {
      var res = await fetch('/api/setup/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-setup-token': SETUP_TOKEN },
        body: JSON.stringify({ username: username, password: password }),
      });
      var data = await res.json();
      if (res.ok && data.ok) {
        document.getElementById('card').innerHTML =
          '<div class="done"><div class="big">✅</div>' +
          '<h1>已保存</h1><p class="sub">' + (data.username || '') +
          ' 的凭据已写入本机，可以关闭这个页面了。</p>' +
          '<p class="sub">3 秒后自动关闭…</p></div>';
        setTimeout(function () { window.close(); }, 3000);
        return;
      }
      msg.className = 'msg err';
      msg.textContent = data.message || '登录失败，请检查学号和密码';
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = '请求失败：' + (err && err.message ? err.message : err);
    } finally {
      btn.disabled = false;
      document.getElementById('p').value = '';
    }
  });
</script>
</body>
</html>`;
}

function maskUser(username: string): string {
  if (username.length <= 4) return username;
  return username.slice(0, 3) + '***' + username.slice(-2);
}

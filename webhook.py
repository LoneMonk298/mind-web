#!/usr/bin/env python3
# GitHub Webhook 接收器 → 触发 mind-web deploy.sh
# 要求：
#   1. 校验 X-Hub-Signature-256（secret 用环境变量 WEBHOOK_SECRET）
#   2. 先返回 200，再 nohup bash deploy.sh & 后台跑（避免 GitHub 20 秒超时）
#   3. 只允许 refs/heads/main
import os, hmac, hashlib, json, subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer

SECRET = os.environ.get('WEBHOOK_SECRET', '').encode()
DEPLOY = os.environ.get('DEPLOY_CMD', 'bash /www/wwwroot/mind-web/deploy.sh')

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)
        sig = self.headers.get('X-Hub-Signature-256', '')
        event = self.headers.get('X-GitHub-Event', '')

        # 1. 校验签名
        if not SECRET:
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b'no secret configured')
            return
        expected = 'sha256=' + hmac.new(SECRET, body, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            self.send_response(403)
            self.end_headers()
            self.wfile.write(b'invalid signature')
            return

        # 2. 只处理 push 到 main
        if event != 'push':
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'ignored: not push')
            return
        try:
            data = json.loads(body)
        except Exception:
            self.send_response(400)
            self.end_headers()
            self.wfile.write(b'bad json')
            return
        ref = data.get('ref', '')
        if ref != 'refs/heads/main':
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'ignored: not main')
            return

        # 3. 先返回 200，再后台跑 deploy
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'ok, deploying')
        subprocess.Popen(['bash', '-c', f'nohup {DEPLOY} >> /tmp/mind-web-deploy.log 2>&1 &'], start_new_session=True)

    def log_message(self, fmt, *args):
        print(fmt % args)

if __name__ == '__main__':
    port = int(os.environ.get('WEBHOOK_PORT', '18181'))
    server = HTTPServer(('127.0.0.1', port), Handler)
    print(f'webhook listening on 127.0.0.1:{port}')
    server.serve_forever()

// A private Chrome DevTools pipe for the room's own browser. Only table actions cross the room API.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const width = 1024,
    height = 660;
function executable() {
    const cache = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
    const installed = fs.existsSync(cache)
        ? fs
              .readdirSync(cache, { withFileTypes: true })
              .filter((e) => e.isDirectory())
              .map((e) => path.join(cache, e.name, 'chrome-linux64', 'chrome'))
              .reverse()
        : [];
    const file = [
        process.env.GAME_CHROME,
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
        ...installed
    ].find((f) => {
        try {
            fs.accessSync(f, fs.constants.X_OK);
            return true;
        } catch {
            return false;
        }
    });
    if (!file) throw Error('三國殺 OL 多人桌需要 Chromium。請設定 GAME_CHROME。');
    return file;
}
class Browser {
    async open(origin) {
        const url = new URL('/assets/noname/frame.html', origin);
        const chrome = executable();
        this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sgs-ol-room-'));
        this.child = spawn(
            chrome,
            [
                '--headless',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--no-first-run',
                '--disable-background-networking',
                '--disable-extensions',
                '--mute-audio',
                '--remote-debugging-pipe',
                '--user-data-dir=' + this.profile,
                'about:blank'
            ],
            { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
        );
        this.pending = new Map();
        this.serial = 0;
        let buffer = '';
        const incoming = this.child.stdio[4];
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk) => {
            buffer += chunk;
            let end;
            while ((end = buffer.indexOf('\0')) >= 0) {
                const msg = JSON.parse(buffer.slice(0, end));
                buffer = buffer.slice(end + 1);
                const command = this.pending.get(msg.id);
                if (command) {
                    this.pending.delete(msg.id);
                    msg.error ? command.reject(Error(msg.error.message)) : command.resolve(msg.result);
                }
            }
        });
        const closed = () => {
            this.closed = true;
            for (const cmd of this.pending.values()) cmd.reject(Error('三國殺 OL 的 Chromium 已關閉。'));
            this.pending.clear();
        };
        this.child.on('exit', closed);
        this.child.on('error', closed);
        this.child.stdio[3].on('error', closed);
        const { targetInfos } = await this.send('Target.getTargets', {}, false);
        const target = targetInfos.find((t) => t.type === 'page');
        this.session = (
            await this.send('Target.attachToTarget', { targetId: target.targetId, flatten: true }, false)
        ).sessionId;
        await this.send('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false
        });
        await this.send('Page.navigate', { url: url.href });
        await this.until('!!window.OlEngine');
        await this.eval('OlEngine.ready.then(()=>true)');
    }
    send(method, params = {}, page = true) {
        if (this.closed) return Promise.reject(Error('牌桌已關閉'));
        const id = ++this.serial;
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pending.delete(id);
                reject(Error('牌桌無回應 ' + method));
            }, 60000);
            this.pending.set(id, {
                resolve: (value) => {
                    clearTimeout(timeout);
                    resolve(value);
                },
                reject: (err) => {
                    clearTimeout(timeout);
                    reject(err);
                }
            });
            this.child.stdio[3].write(
                JSON.stringify({ id, method, params, sessionId: page ? this.session : undefined }) + '\0'
            );
        });
    }
    async eval(expression) {
        const answer = await this.send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true
        });
        if (answer.exceptionDetails)
            throw Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
        return answer.result.value;
    }
    async until(expression) {
        const start = Date.now();
        while (!(await this.eval(expression))) {
            if (Date.now() - start > 90000) throw Error('三國殺 OL 規則核心等候逾時');
            await wait(40);
        }
    }
    async start(seats) {
        await this.eval('OlEngine.start(' + JSON.stringify(seats) + ',true)');
    }
    async settle() {
        await wait(75);
        await this.until('OlEngine.status().over || OlEngine.status().actor >= 0');
    }
    async views(seats) {
        for (;;) {
            await this.settle();
            const views = await this.eval(
                '(' + JSON.stringify(seats) + ').map((p,i)=>p.bot ? null : OlEngine.view(i))'
            );
            const active = views.find((v) => v && v.actor >= 0);
            if (!active) {
                if (views.some((v) => v?.over)) return views;
                continue;
            }
            const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 74 });
            // A timed decision can expire during capture. Deliver an image only to the same decision owner.
            if (await this.isCurrent(active)) {
                views[active.actor].screen = 'data:image/jpeg;base64,' + data;
                return views;
            }
        }
    }
    async isCurrent(view) {
        const state = await this.eval('OlEngine.status()');
        return state.actor === view.actor && state.revision === view.revision && state.over === view.over;
    }
    async act(move, view) {
        const args = ',' + view.actor + ',' + view.revision;
        if (Number.isSafeInteger(move.index) && view.controls[move.index]) {
            const label = JSON.stringify(view.controls[move.index].label);
            return this.eval('OlEngine.act(' + move.index + args + ',' + label + ')');
        }
        const point = (x, y) =>
            [x, y].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
        if (!point(move.x, move.y)) return false;
        const x = Math.min(width - 1, Math.floor(move.x * width)),
            y = Math.min(height - 1, Math.floor(move.y * height));
        if (!(await this.eval('OlEngine.canPoint(' + x + ',' + y + args + ')'))) return false;
        if (move.scroll === 1 || move.scroll === -1) {
            await this.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x,
                y,
                deltaX: 0,
                deltaY: move.scroll * 160
            });
            return true;
        }
        const drag = point(move.toX, move.toY);
        const toX = drag ? Math.min(width - 1, Math.floor(move.toX * width)) : x,
            toY = drag ? Math.min(height - 1, Math.floor(move.toY * height)) : y;
        await this.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x,
            y,
            button: 'left',
            buttons: 1,
            clickCount: 1
        });
        if (drag)
            for (let i = 1; i <= 5; i++)
                await this.send('Input.dispatchMouseEvent', {
                    type: 'mouseMoved',
                    x: x + ((toX - x) * i) / 5,
                    y: y + ((toY - y) * i) / 5,
                    button: 'left',
                    buttons: 1
                });
        await this.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: toX,
            y: toY,
            button: 'left',
            buttons: 0,
            clickCount: 1
        });
        return true;
    }
    async close() {
        if (this.child && !this.closed) {
            const exit = new Promise((resolve) => this.child.once('exit', resolve));
            this.child.kill();
            await exit;
        }
        if (this.profile)
            await fs.promises.rm(this.profile, {
                force: true,
                recursive: true,
                maxRetries: 4,
                retryDelay: 100
            });
    }
}
module.exports = { Browser };

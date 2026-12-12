// Exercise the real lobby picker, waiting rooms and standalone tables on a temporary server.
'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');

async function checkBackground(page, themes) {
    return page.evaluate(async themes => {
        const root = document.documentElement, room = document.querySelector('.room-main');
        const art = () => getComputedStyle(room || root, '::before').backgroundImage;
        const original = root.dataset.theme;
        const background = art(), match = background.match(/url\("([^"]+)"\)/);
        if (!match) throw Error('Missing background at ' + location.href);
        const img = new Image();
        img.src = match[1];
        await img.decode();
        const panels = new Set();
        for (const theme of themes) {
            root.dataset.theme = theme;
            panels.add(getComputedStyle(root).getPropertyValue('--surface'));
            if (art() !== background) throw Error(location.href + ' changed background for ' + theme);
            for (const el of document.querySelectorAll('[data-game="fengsheng"] :is(#draft, .field)')) {
                if (getComputedStyle(el).backgroundImage !== background) throw Error('Wrong Fengsheng artwork');
            }
        }
        root.dataset.theme = original;
        if (panels.size !== themes.length) throw Error('Missing theme colors at ' + location.href);
        return img.src;
    }, themes);
}

async function run() {
    const root = path.join(__dirname, '..');
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'game-backgrounds-'));
    const server = spawn('python3', ['-u', '-c', [
        'from pathlib import Path', 'import sys', 'from open_server import GameServer, GameHandler',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as srv:',
        '    srv.data_dir = Path(sys.argv[1])', '    print(srv.server_port, flush=True)', '    srv.serve_forever()'
    ].join('\n'), data], {cwd: root, stdio: ['ignore', 'pipe', 'inherit']});
    let browser;
    try {
        const lines = createInterface({input: server.stdout});
        const {value: port} = await lines[Symbol.asyncIterator]().next();
        lines.close();
        const base = 'http://127.0.0.1:' + port;
        browser = await puppeteer.launch({headless: true, executablePath: process.env.GAME_CHROME,
            args: ['--no-sandbox', '--disable-dev-shm-usage']});
        const lobby = await browser.newPage(), page = await browser.newPage();
        await lobby.goto(base);
        const picker = '[data-theme-picker] select';
        const themes = await lobby.$$eval(picker + ' option', nodes => nodes.map(o => o.value));
        assert.equal(themes.length, 7);
        await lobby.select(picker, 'paper');
        const files = (await fs.readdir(path.join(root, 'games'))).filter(f => f.endsWith('.html'));
        const seen = new Set();
        for (const file of files) {
            const slug = file.slice(0, -5), url = base + '/' + slug;
            await page.goto(url);
            const cover = await checkBackground(page, themes);
            if (slug === 'fengsheng') {
                await lobby.evaluate(() => localStorage.setItem('fengsheng-art-style', 'secret'));
                await page.waitForSelector('.room-cover img[src$="fengsheng-secret-table.webp"]');
                const secret = await checkBackground(page, themes);
                assert.match(secret, /fengsheng-secret-table\.webp$/);
                await page.goto(url + '?solo=1');
                assert.equal(await checkBackground(page, themes), secret);
                await lobby.evaluate(() => localStorage.removeItem('fengsheng-art-style'));
                await page.waitForSelector('html[data-fengsheng-art="standard"]');
            }
            if (await page.$('.room-main')) await page.goto(url + '?solo=1');
            assert.equal(await page.$eval('html', el => el.dataset.game), slug);
            assert.equal(await page.$eval('html', el => el.dataset.theme), 'paper');
            assert.equal(await checkBackground(page, themes), cover, slug + ' room and table');
            assert.ok(!seen.has(cover), slug + ' should have its own background');
            seen.add(cover);
            await lobby.select(picker, 'night');
            await page.waitForSelector('html[data-theme="night"]');
            assert.equal(await checkBackground(page, themes), cover);
            await lobby.select(picker, 'paper');
            console.log(slug, new URL(cover).pathname);
        }
    } finally {
        if (browser) await browser.close();
        server.kill();
        await fs.rm(data, {recursive: true, force: true});
    }
}

run().catch(err => { console.error(err); process.exitCode = 1; });

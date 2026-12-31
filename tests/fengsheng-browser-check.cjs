'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { currentRulesVersion, openingSourceHash } = require('../games/assets/fengsheng.js');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const root = path.resolve(__dirname, '..');
const poolFile = 'fengsheng-openings-v' + currentRulesVersion + '.js';
const published = require('node:fs').existsSync(path.join(root, 'games/assets', poolFile)) ?
    require('../games/assets/' + poolFile) : null;
const fallback = !published ? 'missing' : published.sourceHash !== openingSourceHash() ? 'stale' : null;

// Exercise both the optional pool and the ordinary dealer without running a simulation.
// Only the test browser receives this existing, legal lineup.
async function mockPoolDownload(page) {
    const opening = {
        seed: 100008, firstSeat: 4, redWins: 48, games: 100,
        roles: ['潛伏戰線', '潛伏戰線', '軍情處', '潛伏戰線', '打醬油', '打醬油', '軍情處', '軍情處'],
        heroes: ['貝雷帽', '老金', '譯電員', '閃靈', '怪盜九九', '大美女', '黑玫瑰', '六姐']
    };
    const fixture = { rulesVersion: currentRulesVersion, sourceHash: openingSourceHash(), openings: [opening] };
    await page.setRequestInterception(true);
    page.on('request', req => new URL(req.url()).pathname === '/assets/' + poolFile ?
        req.respond({ contentType: 'text/javascript', body: 'window.FengshengOpeningsV' + currentRulesVersion +
            ' = ' + JSON.stringify(fixture) }) : req.continue());
}

async function expandDraftSkills(page, hero) {
    const { names, rows } = await page.$eval('#heroDetail', (el, hero) => {
        const names = FengshengData.heroes[hero].skills;
        const rows = Array.from(el.querySelectorAll('[data-skill-key]'), button => {
            const name = button.dataset.skillKey;
            const text = () => button.querySelector('span').textContent;
            const brief = text(), collapsed = button.getAttribute('aria-expanded');
            button.click();
            return { name, brief, collapsed, full: text(), expanded: button.getAttribute('aria-expanded'),
                rule: FengshengData.skills[name] };
        });
        return { names, rows };
    }, hero);
    assert.deepEqual(rows.map(row => row.name), names, hero);
    for (const row of rows) {
        assert.equal(row.collapsed, 'false', row.name);
        assert.ok(row.brief && row.brief.length < row.rule.length, row.name);
        assert.equal(row.expanded, 'true', row.name);
        assert.equal(row.full, row.rule, row.name);
        if (row.name === '英雄本色') {
            assert.match(row.brief, /收黑.*另一人一黑.*第三黑.*反擊/);
            assert.match(row.full, /真偽莫辨.*另一人一張黑情報.*第三黑陣亡.*反擊.*自動燒黑/);
            assert.doesNotMatch(row.brief + row.full, /不屈|摸兩張|不能反擊/);
        } else if (row.name === '鬼手') {
            assert.match(row.brief, /每局一次.*他人情報區/);
            assert.doesNotMatch(row.brief + row.full, /自己|任一人/);
        } else if (row.name === '陰謀') {
            assert.match(row.brief, /最多抽兩張.*可重複選同一人/);
        }
    }
}

async function checkViewport(frame, selectors) {
    await frame.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const problems = await frame.evaluate((selectors) => {
        const issues = [];
        const root = document.scrollingElement;
        window.scrollTo(0, root.scrollHeight);
        if (root.scrollHeight > root.clientHeight || root.scrollWidth > root.clientWidth || window.scrollY) {
            issues.push('document ' + root.scrollWidth + '×' + root.scrollHeight);
        }
        const scope = document.querySelector('dialog[open]') || document;
        for (const el of scope.querySelectorAll('*')) {
            if (!el.clientWidth || !el.clientHeight) continue;
            const css = getComputedStyle(el);
            if ((/^(auto|scroll)$/.test(css.overflowY) && el.scrollHeight > el.clientHeight + 1) ||
                (/^(auto|scroll)$/.test(css.overflowX) && el.scrollWidth > el.clientWidth + 1)) {
                issues.push('scrollbar on ' + (el.id || el.className || el.tagName));
            }
        }
        for (const selector of selectors) {
            const elements = document.querySelectorAll(selector);
            if (!elements.length) issues.push('missing ' + selector);
            for (const el of elements) {
                const r = el.getBoundingClientRect();
                const hit = (y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y));
                if (!r.width || !r.height || r.top < 0 || r.left < 0 || r.bottom > innerHeight + 1 ||
                    r.right > innerWidth + 1 || !hit(r.top + r.height / 2) ||
                    (el.matches('button') && (!hit(r.top + 3) || !hit(r.bottom - 3)))) {
                    issues.push('obscured ' + selector + ' ' + el.textContent.trim().slice(0, 28));
                }
            }
        }
        return issues.map((issue) => innerWidth + '×' + innerHeight + ': ' + issue);
    }, selectors);
    assert.deepEqual(problems, []);
}

async function revealPage(frame, selector) {
    for (let attempt = 0; attempt < 100; attempt++) {
        const button = await frame.$eval(selector, el => {
            const win = el.closest('.page-window');
            if (!win) return null;
            const box = win.getBoundingClientRect(), r = el.getBoundingClientRect();
            const side = r.left < box.left - 1 ? 'prev' : r.right > box.right + 1 ? 'next' : null;
            if (!side) return null;
            const nav = win.nextElementSibling;
            if (nav.hidden || nav.querySelector('[data-' + side + ']').disabled) throw Error('Missing page for ' + el.textContent);
            return [nav.getAttribute('aria-label'), side];
        });
        if (!button) return;
        await frame.click('nav[aria-label="' + button[0] + '"] [data-' + button[1] + ']');
    }
    throw Error('Could not reach ' + selector);
}

// Measure text against its actual solid panel, including inherited colors from tables.css.
async function checkThemeText(page, selectors) {
    const issues = await page.evaluate(selectors => {
        const picker = document.querySelector('.game-theme-setting select');
        const original = picker.value;
        const apply = value => {
            picker.value = value;
            picker.dispatchEvent(new Event('change'));
        };
        const luminance = rgb => {
            const [r, g, b] = rgb.match(/[\d.]+/g).map(Number).map(n => {
                const v = n / 255;
                return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
            });
            return .2126 * r + .7152 * g + .0722 * b;
        };
        const issues = [];
        try {
            if (picker.options.length !== 7) throw Error('Expected the seven lobby themes');
            for (const option of picker.options) {
                apply(option.value);
                for (const selector of selectors) {
                    const el = document.querySelector(selector);
                    if (!el) throw Error('Missing contrast sample ' + selector);
                    let panel = el;
                    while (getComputedStyle(panel).backgroundColor === 'rgba(0, 0, 0, 0)') panel = panel.parentElement;
                    const fg = luminance(getComputedStyle(el).color), bg = luminance(getComputedStyle(panel).backgroundColor);
                    const ratio = (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
                    if (ratio < 4.5) issues.push(option.value + ' ' + selector + ' ' + ratio.toFixed(2));
                }
            }
        } finally { apply(original); }
        return issues;
    }, selectors);
    assert.deepEqual(issues, []);
}

async function copyReport(page, table = page) {
    await page.bringToFront();
    await page.browserContext().overridePermissions(new URL(page.url()).origin,
        ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    await table.click('#copyHistory');
    await table.waitForFunction(() => document.getElementById('historyCopyStatus').textContent === '已複製');
    return page.evaluate(() => navigator.clipboard.readText());
}

async function draft(frame, hero) {
    await frame.waitForSelector('[data-hero="' + hero + '"]:enabled');
    // ResizeObserver schedules pagination for the next frame after a viewport change.
    await frame.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const overlappingRows = await frame.$$eval('#generals .hero-tile', tiles => {
        const boxes = tiles.map(tile => tile.getBoundingClientRect());
        return boxes.some((box, i) => i > 0 && box.top > boxes[i - 1].top + 1 && box.top < boxes[i - 1].bottom - 1);
    });
    assert.ok(!overlappingRows, 'portrait rows must leave each agent name visible');
    await revealPage(frame, '#generals [data-hero]:last-child');
    await checkViewport(frame, ['#confirmDraft', '#generals [data-hero]:last-child']);
    await revealPage(frame, '[data-hero="' + hero + '"]');
    await frame.click('[data-hero="' + hero + '"]');
    await frame.click('#confirmDraft');
}

async function checkArtStyles(page) {
    const style = () => page.evaluate(() => document.documentElement.dataset.fengshengArt);
    assert.equal(await style(), 'standard');
    assert.deepEqual(await page.$$eval('#filters button', buttons => buttons.map(b => b.textContent)), ['所有角色', '特殊角色']);
    assert.equal(await page.$$eval('#generals [data-hero]', els => els.length), 20);
    await page.click('[data-pack="特殊角色"]');
    await page.click('[data-hero="攝影師"]');
    const before = await page.evaluate(() => [game.hero, game.match.actions.length, game.view.decision]);
    await page.click('#draft [data-choose-art]');
    const options = await page.$$eval('#artDialog input[name="fengsheng-art"]', radios =>
        radios.map(radio => [radio.value, radio.labels[0].textContent.trim()]));
    assert.deepEqual(options, [
        ['standard', '風聲標準版'],
        ['secret', '絕密行動'],
        ['blacklist', '黑名單'],
        ['crisis', '諜影危機'],
        ['return', '風聲再臨'],
        ['collector', '諜戰典藏版'],
        ['ironhouse', '鐵屋子'],
        ['mansion', '老洋房']
    ]);
    const viewport = page.viewport();
    for (const [width, height] of [[320, 568], [568, 320], [1366, 650]]) {
        await page.setViewport({...viewport, width, height, deviceScaleFactor: 1});
        await checkViewport(page, ['#artTarget', '#artDialog .art-choice', '#artDialog [data-close]', '#artNote']);
    }
    await page.setViewport(viewport);
    for (const [art] of options) {
        await page.click('#artDialog label[data-fengsheng-art="' + art + '"]');
        const result = await page.evaluate(async () => {
            const root = document.documentElement, checked = document.querySelector('#artDialog input:checked');
            const css = getComputedStyle(root);
            const base = document.querySelector('link[href$="fengsheng.css"]').href;
            const files = await Promise.all(['--agent-portraits', '--role-back-art', '--card-art', '--card-back-art', '--table-art'].map(async key => {
                const file = css.getPropertyValue(key).match(/url\(["']?([^"')]+)["']?\)/)[1];
                const img = new Image();
                img.src = new URL(file, base);
                await img.decode();
                return new URL(img.src).pathname.split('/').pop();
            }));
            return {files, selected: checked.value, preview: getComputedStyle(checked.closest('label').firstElementChild).backgroundImage,
                special: getComputedStyle(document.querySelector('#draftPortrait')).backgroundImage,
                scene: getComputedStyle(document.querySelector('#draft')).backgroundImage,
                label: document.querySelector('#artName').textContent === checked.labels[0].textContent.trim()};
        });
        const files = art === 'standard' ? ['fengsheng-agents.webp', 'fengsheng-role-back.webp', 'fengsheng-cards.webp', 'fengsheng-back.webp', 'fengsheng.webp'] :
            ['agents', 'role-back', 'cards', 'back', 'table'].map(asset => 'fengsheng-' + art + '-' + asset + '.webp');
        assert.deepEqual(result.files, files);
        assert.equal(await style(), art);
        assert.equal(result.selected, art);
        assert.ok(result.label && result.preview.includes(files[0]) && result.special.includes(files[1]) && result.scene.includes(files[4]));
    }
    assert.deepEqual(await page.evaluate(() => [game.hero, game.match.actions.length, game.view.decision]), before);
    await page.reload();
    assert.equal(await style(), 'mansion');
    for (const retired of ['shanghai', 'classic', 'noir', 'unknown']) {
        await page.evaluate(value => localStorage.setItem('fengsheng-art-style', value), retired);
        await page.reload();
        assert.equal(await style(), 'standard');
        assert.equal(await page.$eval('#artDialog input:checked', radio => radio.value), 'standard');
    }
}

async function checkIndividualArt(page) {
    await page.evaluate(() => window.startSoloFixture(Fengsheng.currentRulesVersion));
    await revealPage(page, '[data-hero="小馬哥"]');
    await page.click('[data-hero="小馬哥"]');
    const draftState = () => page.evaluate(() => [game.hero, game.match.actions.length, game.view.decision]);
    const before = await draftState();
    if (await page.$eval('#draftFile', el => el.hasAttribute('popover'))) await page.click('#draftFileBtn');
    await page.click('#draftPortrait');
    assert.equal(await page.$eval('#artDialog[open] #artTarget', el => el.value), '小馬哥');
    const target = name => page.select('#artTarget', name);
    const select = style => page.click('#artDialog label[data-fengsheng-art="' + style + '"]');
    const image = selector => page.$eval(selector, el => getComputedStyle(el).backgroundImage);
    const portrait = name => image('#generals [data-hero="' + name + '"] .agent-portrait');
    await select('secret');
    await target('貝雷帽');
    await select('blacklist');
    await target('老鬼');
    await select('standard'); // Pin the current default before changing it.
    await target('攝影師');
    await select('ironhouse');
    const viewport = page.viewport();
    for (const [width, height] of [[320, 568], [568, 320], [1366, 650]]) {
        await page.setViewport({...viewport, width, height, deviceScaleFactor: 1});
        await checkViewport(page, ['#artTarget', '#artFollow', '#artDialog .art-choice', '#artNote']);
    }
    await page.setViewport(viewport);
    await target('');
    await select('mansion');
    assert.deepEqual(await draftState(), before);
    assert.match(await image('#draftPortrait'), /fengsheng-secret-agents\.webp/);
    assert.equal(await page.$eval('#artName', el => el.textContent), '自訂 4 人');
    await page.reload();
    await page.waitForSelector('#generals [data-hero]');
    assert.match(await portrait('小馬哥'), /fengsheng-secret-agents\.webp/);
    assert.match(await portrait('貝雷帽'), /fengsheng-blacklist-agents\.webp/);
    assert.match(await portrait('老鬼'), /fengsheng-agents\.webp/);
    assert.match(await portrait('攝影師'), /fengsheng-ironhouse-role-back\.webp/);
    assert.match(await portrait('六姐'), /fengsheng-mansion-agents\.webp/);
    await page.click('#draft [data-choose-art]');
    // Each gallery must keep all eight distinct previews even for a customized character.
    assert.deepEqual(await page.evaluate(() => {
        const menu = document.getElementById('artTarget');
        const styles = [...document.querySelectorAll('#artDialog .art-choice')];
        return FengshengData.agents.filter(hero => {
            menu.value = hero.name;
            menu.dispatchEvent(new Event('change'));
            return menu.value !== hero.name || styles.some(label => {
                const art = label.dataset.fengshengArt;
                const file = 'fengsheng-' + (art === 'standard' ? '' : art + '-') + (hero.special ? 'role-back' : 'agents') + '.webp';
                const css = getComputedStyle(label.querySelector('.agent-portrait'));
                if (!css.backgroundImage.includes(file)) return true;
                if (hero.special) return css.backgroundSize !== 'cover';
                return Math.round(parseFloat(css.backgroundPositionX) * 3 / 100) !== hero.i % 4 ||
                    Math.round(parseFloat(css.backgroundPositionY) * 3 / 100) !== Math.floor(hero.i / 4);
            });
        }).map(hero => hero.name);
    }), []);
    await page.click('#artDialog [data-close]');
    await page.evaluate(() => {
        window.startSoloFixture(Fengsheng.currentRulesVersion);
        game.match.move(0, {hero: '小馬哥'});
        game.refresh(game.match.view(0), true);
        game.detail(0);
    });
    assert.match(await image('#self .agent-portrait'), /fengsheng-secret-agents\.webp/);
    await page.click('#detail [data-portrait]');
    assert.equal(await page.$eval('#artDialog[open] #artTarget', el => el.value), '小馬哥');
    await page.click('#artFollow');
    assert.match(await image('#detail [data-portrait]'), /fengsheng-mansion-agents\.webp/);
    assert.match(await image('#self .agent-portrait'), /fengsheng-mansion-agents\.webp/);
    for (const name of ['貝雷帽', '老鬼', '攝影師']) {
        await target(name);
        await page.click('#artFollow:enabled');
    }
    await target('');
    await select('standard');
    assert.equal(await page.$eval('#artName', el => el.textContent), '風聲標準版');
}

async function checkRivals(frame, columns) {
    const layout = await frame.$eval('#rivals', (rivals) => {
        // Room playback can replace the seat nodes between browser calls.
        const rects = Array.from(rivals.querySelectorAll('.seat'), (el) => el.getBoundingClientRect());
        return {
            visible: rects.every((r) => r.width >= 100 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight),
            columns: new Set(rects.map((r) => Math.round(r.left))).size,
            count: rects.length
        };
    });
    assert.deepEqual(layout, { visible: true, columns, count: 7 });
}

async function checkPredictions(frame) {
    await frame.click('.table-tools > #predictionBtn');
    const cells = '#predictionRows td';
    const percentages = await frame.$$eval(cells, (els) => els.map((el) => el.textContent));
    assert.equal(percentages.length, await frame.evaluate(() => game.rulesVersion >= 15 ? 21 : 10));
    assert.ok(percentages.every((s) => s.endsWith('%')));
    await frame.click('#rawPredictions');
    const result = await frame.evaluate(() => {
        const view = game.view, seat = game.seat;
        const others = view.players.filter((p) => p.i !== seat);
        const probs = game.match ? game.match.roleProbs(game.match.players[seat]) : view.rolePredictions.at(-1).probs;
        const dialog = document.getElementById('predictionDialog');
        const rect = document.getElementById('predictionBtn').getBoundingClientRect();
        return {
            shown: [...dialog.querySelectorAll('td')].map((el) => el.textContent),
            expected: others.flatMap((p) => Object.values(probs[p.i]).map(String)),
            labels: [...dialog.querySelectorAll('.prediction-seat')].map((el) => el.textContent),
            expectedLabels: others.map((p) => (p.i + 1) + ' 號 · ' + (p.hero || p.name)),
            status: [...dialog.querySelectorAll('.prediction-status')].map((el) => el.textContent),
            expectedStatus: others.map((p) => {
                if (p.role) return (view.showAllFactions ? '實際陣營・' : '已公開・') + p.camp;
                if (p.probeResult?.role) return '私查確認・' + FengshengData.camps[p.probeResult.role];
                const row = probs[p.i];
                const [top, next] = Object.keys(row).sort((a, b) => row[b] - row[a]);
                if (Math.abs(row[top] - row[next]) < 1e-10) return '打醬油' in row ? '尚難判定' : '紅藍各半';
                if (!row[next]) return '推算確定・' + (top === '打醬油' ? top : FengshengData.camps[top]);
                return '偏' + (FengshengData.campColors[top] || top);
            }),
            own: document.getElementById('predictionPerspective').textContent.includes(view.players[seat].role),
            fits: rect.top < 100 && rect.right <= innerWidth && rect.right > innerWidth / 2 &&
                dialog.scrollWidth <= dialog.clientWidth
        };
    });
    assert.deepEqual(result.shown, result.expected);
    assert.deepEqual(result.labels, result.expectedLabels);
    assert.deepEqual(result.status, result.expectedStatus);
    assert.ok(result.own && result.fits);
    await frame.click('#rawPredictions');
    await Promise.all([
        frame.evaluate(() => new Promise((resolve) => document.getElementById('predictionDialog').addEventListener('close', () => resolve(), { once: true }))),
        frame.click('#predictionDialog [data-close]')
    ]);
}

async function checkFlashProbe(page) {
    const odds = await page.evaluate(() => {
        window.startSoloFixture(112, 46);
        const g = game.match;
        for (const action of [{ showAllFactions: false }, { hero: '老槍' }, { key: 'pass' },
            { key: 'use/試探/217' }, { key: '6' }]) {
            if (!g.move(0, action)) throw Error('試探 failed');
        }
        game.refresh(g.view(0), true);
        return game.predictionsAtEvent()[6];
    });
    assert.equal(odds.潛伏戰線, 0);
    assert.ok(odds.軍情處 > 0 && odds.打醬油 > 0);
    assert.equal(await page.$eval('#rivals [data-mark-seat="6"]', el => el.textContent), '私查排除紅方・偏藍 60%');
    await page.click('#rivals [data-seat="6"] .seat-title');
    assert.match(await page.$eval('#detail .secret-mission', el => el.textContent), /紅方.*全員陣亡.*各 2 張/);
    await page.click('#detailDialog [data-close]');
}

async function checkCampMarks(page) {
    const marker = i => '#rivals [data-mark-seat="' + i + '"]';
    const pick = async (seat, role) => {
        await page.click(marker(seat));
        await page.click('#campDialog [data-mark="' + role + '"]:enabled');
    };
    const raw = () => page.evaluate(() => ({
        probs: game.view.roleProbs, inferred: game.match.roleProbs(game.match.players[game.seat]),
        record: game.match.record(), decision: game.view.decision, selected: game.selected,
        identities: game.view.players.map(p => p.role)
    }));
    const before = await raw();
    assert.equal(await page.$$eval('#rivals .camp-button', es => es.length), 7);
    assert.equal(await page.$('#self [data-mark-seat]'), null);
    const original = await page.$eval(marker(7), el => el.textContent);
    await page.click(marker(7));
    await checkViewport(page, ['#campDialog[open] [data-mark]']);
    assert.equal(await page.$eval('#campDialog [data-mark=""]', el => el.disabled), true);
    await page.click('#campDialog [data-mark="潛伏戰線"]');
    assert.equal(await page.$eval(marker(7), el => el.textContent), '紅方 100%');
    const projected = () => page.evaluate(() => {
        const count = { color: '紅', before: 2, after: 3, consequence: '若收件人是紅方，紅方獲勝' };
        const details = game.intelDetails({ holder: 7, sender: 0, delivery: '直達', publicColor: '紅', count });
        return details.querySelector('[data-field="count"]').textContent;
    });
    assert.match(await projected(), /（紅方獲勝）/);
    await page.click('#predictionBtn');
    assert.deepEqual(await page.$$eval('#predictionRows tr:last-child td', es => es.map(el => el.textContent)), ['100%', '0%', '0%']);
    assert.equal(await page.$eval('#predictionRows tr:last-child .prediction-status', el => el.textContent), '標記・紅方');
    await revealPage(page, '#predictionRows [data-mark-seat="7"]');
    await page.click('#predictionRows [data-mark-seat="7"]');
    await page.click('#campDialog [data-mark=""]');
    assert.deepEqual(await page.evaluate(() => game.predictionsAtEvent()), before.probs);
    await revealPage(page, '#predictionRows [data-mark-seat="7"]');
    await page.click('#predictionRows [data-mark-seat="7"]');
    await page.click('#campDialog [data-mark="潛伏戰線"]');
    assert.deepEqual(await page.$$eval('#predictionRows tr:last-child td', es => es.map(el => el.textContent)), ['100%', '0%', '0%']);
    await page.click('#predictionDialog [data-close]');
    await page.click('#rivals [data-seat="7"] .seat-title');
    await page.click('#detail [data-mark-seat="7"]');
    assert.equal(await page.$eval('#campDialog [aria-pressed=true]', el => el.dataset.mark), '潛伏戰線');
    await page.click('#campDialog [data-mark="軍情處"]');
    assert.match(await page.$eval('#detailTitle', el => el.textContent), /標記・藍方 100%/);
    assert.doesNotMatch(await projected(), /獲勝/);
    await page.click('#detailDialog [data-close]');
    const after = await page.evaluate(() => game.predictionsAtEvent());
    assert.deepEqual(after[7], { 潛伏戰線: 0, 軍情處: 1, 打醬油: 0 });
    assert.ok(after.slice(1, 7).some((row, j) => Math.abs(row.軍情處 - before.probs[j + 1].軍情處) > 0.01));
    for (const [key, total] of Object.entries({ 潛伏戰線: 3, 軍情處: 3, 打醬油: 2 }))
        assert.ok(Math.abs(after.reduce((s, row) => s + row[key], 0) - total) < 1e-10);
    assert.deepEqual(await raw(), before);
    await pick(7, '');
    assert.equal(await page.$eval(marker(7), el => el.textContent), original);
    const possible = before.probs.flatMap((p, i) => p.打醬油 ? [i] : []);
    await pick(possible[0], '打醬油');
    await pick(possible[1], '打醬油');
    assert.deepEqual(await page.evaluate(() => game.predictionsAtEvent().map(row => row.打醬油)),
        before.probs.map((_, i) => Number(possible.slice(0, 2).includes(i))));
    // The third soy note exceeds the table count. All three notes still
    // belong to the player and survive a fresh render.
    await pick(possible[2], '打醬油');
    await page.evaluate(() => game.renderSeats());
    const conflict = await page.evaluate(() => game.campReadingAtEvent());
    assert.equal(conflict.conflict, true);
    for (const i of possible.slice(0, 3)) assert.deepEqual(conflict.probs[i], { 潛伏戰線: 0, 軍情處: 0, 打醬油: 1 });
    await page.click('#predictionBtn');
    assert.match(await page.$eval('#predictionPerspective', el => el.textContent), /未標記席位暫用原推算/);
    await page.click('#predictionDialog [data-close]');
    await pick(possible[2], '');
    await pick(possible[0], '');
    await pick(possible[1], '');
    assert.deepEqual(await page.evaluate(() => game.predictionsAtEvent()), before.probs);
    assert.deepEqual(await raw(), before);
}

async function checkMarkPriority(page) {
    // Flash burns two blue intel after the viewer has marked her blue.
    // Only the unmarked seats should change when new evidence arrives.
    await page.evaluate(() => {
        window.startSoloFixture(97, 1708);
        game.choose({ showAllFactions: false });
        game.choose({ hero: '老鬼' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
    });
    const mark = async (i, role) => {
        await page.click('#rivals [data-mark-seat="' + i + '"]');
        await page.click('#campDialog [data-mark="' + role + '"]:enabled');
    };
    const read = () => page.evaluate(() => game.predictionsAtEvent());
    const original = await read();
    await mark(7, '軍情處');
    const pinned = await read();
    assert.equal(pinned[7].軍情處, 1);
    assert.ok(pinned[3].軍情處 < original[3].軍情處);
    const burn = await page.evaluate(() => {
        const g = game.match, target = g.players[1], flash = g.players[7];
        for (let i = 0; i < 2; i++) {
            const [id] = g.pile.splice(g.pile.findIndex(id => g.cards[id].color === '藍'), 1);
            target.intel.push(id);
            if (!g.burnWithSniper(flash, target, id)) throw Error('狙擊 failed');
        }
        game.refresh(g.view(0), true);
        return [flash.hero, game.view.roleProbs[7].軍情處];
    });
    assert.equal(burn[0], '閃靈');
    assert.ok(burn[1] < 0.01);
    assert.equal((await read())[7].軍情處, 1);
    // Simulate a second mark that cannot occur in the original deal.
    await mark(6, '打醬油');
    const rebuilt = await read();
    await page.evaluate(() => {
        const g = game.match, chief = g.players[3], flash = g.players[7];
        g.observeSupport(chief, flash, '調度');
        g.event('skill', chief, '情報處長對閃靈使用【調度】', { skill: '調度', target: flash.i });
        game.refresh(g.view(0), true);
    });
    const later = await read();
    assert.equal(later[6].打醬油, 1);
    assert.equal(later[7].軍情處, 1);
    assert.notEqual(later[3].軍情處, rebuilt[3].軍情處);
    await mark(6, '');
    const conditioned = await read();
    assert.ok(conditioned[3].軍情處 > pinned[3].軍情處);
    assert.equal(conditioned[7].軍情處, 1);
    await mark(7, '');
    assert.deepEqual(await read(), await page.evaluate(() => game.view.roleProbs));
}

async function checkBeretMarks(page) {
    const record = require('./fixtures/fengsheng-beret.cjs')(291).record();
    await page.evaluate(record => {
        game.reset();
        game.seat = 0;
        game.match = Fengsheng.Match.replay(record);
        game.refresh(game.match.view(0), true);
    }, record);
    const marker = i => '#rivals [data-mark-seat="' + i + '"]';
    const badge = i => page.$eval(marker(i), el => el.textContent);
    const mark = async (i, role) => {
        await page.click(marker(i));
        await page.click('#campDialog [data-mark="' + role + '"]:enabled');
    };
    const original = await soloDecision(page);
    assert.match(await badge(1), /^偏藍 /);
    assert.match(await badge(3), /^偏打醬油 /);
    await mark(4, '潛伏戰線');
    await mark(5, '打醬油');
    assert.match(await badge(2), /^偏紅 /);
    await mark(1, '軍情處');
    assert.equal(await badge(2), '依標記・紅方 100%');
    await page.click('#predictionBtn');
    assert.equal(await page.$eval('#predictionRows [data-mark-seat="2"]', el => el.textContent), '依標記・紅方');
    await page.click('#predictionDialog [data-close]');
    await mark(1, '');
    await mark(4, '');
    await mark(5, '');
    assert.deepEqual(await soloDecision(page), original);

    // A room still running the original v96 worker can deliver zero weights.
    // Setting the blue mark here leaves only zero-weight deals.
    await page.evaluate(() => {
        const legacy = game.match.inferRoles(game.match.players[0]);
        game.view.roleProbs = legacy.probs;
        game.view.roleDeals = legacy.weighted.map(({ ranks, weight }) => [ranks.join(''), weight]);
        game.renderSeats();
    });
    assert.equal(await badge(1), '偏紅 75%');
    await page.click(marker(1));
    assert.equal(await page.$$eval('#campDialog .camp-options button:enabled', es => es.length), 3);
    await page.click('#campDialog [data-mark="打醬油"]');
    assert.equal(await badge(1), '醬油 100%');
    const overridden = await page.evaluate(() => game.predictionsAtEvent());
    assert.deepEqual(overridden[1], { 潛伏戰線: 0, 軍情處: 0, 打醬油: 1 });
    for (const [role, n] of Object.entries({ 潛伏戰線: 3, 軍情處: 3, 打醬油: 2 }))
        assert.ok(Math.abs(overridden.reduce((sum, row) => sum + row[role], 0) - n) < 1e-10);
    await mark(1, '軍情處');
    assert.equal(await badge(1), '藍方 100%');
    assert.equal(await badge(3), '依標記・打醬油 100%');
    const after = await page.evaluate(() => game.predictionsAtEvent());
    assert.ok(after.every(row => Object.values(row).every(Number.isFinite)));
    assert.ok(after[2].潛伏戰線 > 0 && after[2].打醬油 > 0);
    await mark(1, '潛伏戰線');
    await mark(1, '');
    await mark(3, '打醬油');
    await mark(3, '');
    assert.deepEqual(await soloDecision(page), original);
    // Ma's own probe confirms the third blue. Jin cannot be red because
    // play continued at three red intel, so only soy now remains.
    await mark(1, '潛伏戰線');
    await page.evaluate(() => {
        game.match.move(0, { key: 'use/試探/340' });
        game.match.move(0, { key: '1' });
        game.refresh(game.match.view(0), true);
    });
    assert.equal(await badge(1), '紅方 100%');
    assert.equal(await page.evaluate(() => game.predictionsAtEvent()[1].潛伏戰線), 1);
    await mark(1, '');
    assert.equal(await badge(1), '私查確認・藍方');
    assert.equal(await badge(3), '推算確定・打醬油 100%');
    const probed = await soloDecision(page);
    await mark(3, '潛伏戰線');
    assert.equal(await badge(3), '紅方 100%');
    assert.deepEqual(await page.evaluate(() => game.predictionsAtEvent()[3]), { 潛伏戰線: 1, 軍情處: 0, 打醬油: 0 });
    await page.click('#predictionBtn');
    const jin = '#predictionRows [data-mark-seat="3"]';
    assert.equal(await page.$eval(jin, e => e.textContent), '標記・紅方');
    await revealPage(page, jin);
    await page.click(jin);
    await page.click('#campDialog [data-mark="軍情處"]:enabled');
    await page.click('#predictionDialog [data-close]');
    assert.equal(await badge(3), '藍方 100%');
    await mark(3, '');
    assert.equal(await badge(3), '推算確定・打醬油 100%');
    assert.deepEqual(await soloDecision(page), probed);
}

function soloDecision(page) {
    return page.evaluate(() => ({
        record: game.match.record(), rng: game.match.rng, prompt: game.match.prompt,
        selection: game.selected, undo: game.undoStack, marks: [...game.campMarks]
    }));
}

async function checkDecisionReview(page) {
    const before = await soloDecision(page);
    const latest = await page.evaluate(() => game.view.events.at(-1));
    await checkViewport(page, ['.table-header #stepBackBtn', '.table-header #pauseBtn', '#fastForwardBtn', '#predictionBtn', '.table-menu summary']);
    await page.click('#stepBackBtn');
    // The decision has replaced the last action, so show that action first.
    assert.equal(await page.$eval('#decision', el => el.textContent), latest.text);
    assert.equal(await page.$eval('#stepForwardBtn', el => el.disabled), true);
    assert.equal(await page.$('#actions button, #hand [data-card], .seat.target'), null);
    await page.click('#stepBackBtn');
    assert.equal(await page.evaluate(() => game.presentedId), await page.evaluate(() => game.view.events.at(-2).id));
    await page.click('#stepForwardBtn');
    assert.equal(await page.evaluate(() => game.presentedId), latest.id);
    await page.$eval('#reviewSlider', el => {
        el.value = el.min;
        el.dispatchEvent(new Event('input'));
    });
    assert.equal(await page.$eval('#stepBackBtn', el => el.disabled), true);
    assert.equal(await page.evaluate(() => game.historyEvents().length), 1);
    assert.match(await page.$eval('#self .seat-title', el => el.textContent), /手牌 3/);
    await page.evaluate(() => {
        game.choose({ key: game.view.options[0].key });
        game.undo();
    });
    assert.deepEqual(await soloDecision(page), before);
    await page.click('#goLiveBtn');
    assert.deepEqual(await soloDecision(page), before);
    assert.ok(await page.$('#actions [data-clear]'));
    assert.equal(await page.$eval('#hand [aria-pressed=true]', el => Number(el.dataset.card)), before.selection);

    // A report may finish while the prediction dialog is still open.
    await page.click('#stepBackBtn');
    await page.click('#stepBackBtn');
    assert.equal(await page.evaluate(() => {
        document.getElementById('pauseBtn').click();
        document.getElementById('predictionBtn').click();
        return game.reviewing && game.running && !document.querySelector('#predictionRows [data-mark-seat]');
    }), true);
    await page.waitForFunction(() => !game.reviewing && !game.running);
    assert.ok(await page.$('#predictionRows [data-mark-seat]'));
    await page.click('#predictionDialog [data-close]');
    assert.deepEqual(await soloDecision(page), before);
}

async function checkPauseAndStep(page) {
    const before = await soloDecision(page);
    const [previous, sent] = await page.evaluate(() => game.view.events.slice(game.reportIndex - 1, game.reportIndex + 1));
    assert.equal(sent.kind, 'transmit');
    await page.click('#pauseBtn');
    assert.equal(await page.$eval('#pauseBtn', el => el.textContent), '繼續播放');
    assert.equal(await page.$eval('#undoBtn', el => el.disabled), true);
    assert.equal(await page.$eval('#decision', el => el.textContent), sent.text);
    assert.ok(await page.$('#center .lane-item'));
    await page.click('#stepBackBtn');
    assert.equal(await page.$eval('#decision', el => el.textContent), previous.text);
    assert.equal(await page.$eval('#transitPanel', el => el.hidden), true);
    assert.equal(await page.$('#center .lane-item'), null);
    const size = page.viewport();
    for (const [width, height] of [[320, 568], [568, 320], [390, 844], [1280, 800]]) {
        await page.setViewport({ ...size, width, height });
        await checkViewport(page, ['.table-header #reviewSlider', '.table-header #pauseBtn', '.table-header #stepBackBtn',
            '.table-header #stepForwardBtn', '.table-header #goLiveBtn', '#fastForwardBtn', '.table-menu summary', '#predictionBtn']);
    }
    await page.setViewport(size);
    // Let the original animation and timer expire. Neither may advance the match.
    await new Promise(resolve => setTimeout(resolve, 4200));
    assert.deepEqual(await page.evaluate(() => [game.running, game.reviewing, game.presentedId]), [false, true, previous.id]);
    assert.deepEqual(await soloDecision(page), before);
    await page.click('#pauseBtn');
    assert.deepEqual(await page.evaluate(() => [game.running, game.presentedId]), [true, sent.id]);
    assert.equal(await page.$eval('#transitPanel', el => el.hidden), false);
    await page.click('#pauseBtn');
    assert.equal(await page.$eval('#decision', el => el.textContent), sent.text);
    await page.click('#stepBackBtn');
    await page.click('#pauseBtn');
    assert.deepEqual(await soloDecision(page), before);
    // Rejoin live play before the existing undo test.
    await page.click('#goLiveBtn');
    assert.equal(await page.$eval('#undoBtn', el => el.disabled), false);
}

async function undoFromMenu(page) {
    assert.equal(await page.$eval('#undoBtn', el => el.checkVisibility()), false);
    await page.click('.table-menu summary');
    await checkViewport(page, ['.table-menu .menu-panel #undoBtn']);
    await page.click('#undoBtn');
    assert.equal(await page.$eval('.table-menu', el => el.open), false);
}

async function checkUndo(page) {
    const result = await page.evaluate(() => {
        const sent = game.match.events.find(e => e.kind === 'transmit');
        game.intervals.set(sent.id, 1.3);
        game.undo();
        const match = game.match;
        const staleInterval = game.intervals.has(sent.id);
        const current = { version: match.rulesVersion, players: match.players.length, turn: match.prompt.seat, sends: match.events.filter((e) => e.kind === 'transmit').length };
        const v82 = new Fengsheng.Match(match.players.map(({ name, ai }) => ({ name, ai })), 619, 82, null);
        game.refresh(v82.view(0), true);
        const previousRules = ['deckRules', 'privateProbeRules', 'heroicDrawRule', 'refillBonusRule']
            .map(id => document.getElementById(id).textContent);
        const old = new Fengsheng.Match(Array.from({ length: 5 }, (_, i) => ({ name: 'P' + i, ai: i > 0 })), 2, 2);
        old.move(0, { hero: '職業殺手' });
        const record = old.record();
        const previous = new Fengsheng.Match(match.players.slice(0, 6).map(({ name, ai }) => ({ name, ai })), 2, 3);
        game.refresh(previous.view(0), true);
        const oldSixTiming = game.cards.find((c) => c.name === '截獲').timing;
        const oldSixRulesHidden = document.querySelector('#cardOrderRules').hidden;
        game.match = Fengsheng.Match.replay(record);
        game.undoStack = [];
        game.refresh(game.match.view(0), true);
        // ID 80 only exists in this edition. Its face and move must survive a real undo.
        const face = document.querySelector('#hand [data-card="80"]');
        const card = face?.querySelector('.fs-card-sub')?.textContent;
        game.choose({ key: 'send/80' });
        game.undo();
        return {
            current, card, staleInterval, previousRules, oldSixTiming, oldSixRulesHidden, legacy: JSON.stringify(game.match.record()) === JSON.stringify(record),
            restored: game.match.cardSummary(80), oldSeats: document.querySelectorAll('.seat').length,
            deck: document.getElementById('deckRules').textContent
        };
    });
    assert.deepEqual(result.current, { version: currentRulesVersion, players: 8, turn: 0, sends: 0 });
    assert.equal(result.staleInterval, false);
    assert.match(result.previousRules[0], /全副 58 張/);
    assert.match(result.previousRules[1], /共 12 張/);
    assert.match(result.previousRules[2], /放黑後摸三張牌/);
    assert.match(result.previousRules[3], /老金再摸兩張牌/);
    assert.equal(result.oldSixTiming, '他人傳遞時');
    assert.ok(result.oldSixRulesHidden);
    assert.equal(result.legacy, true);
    assert.equal(result.oldSeats, 5);
    assert.match(result.deck, /81 張/);
    assert.match(result.card, /軍情處.*棄/);
    assert.match(result.restored, /試探 · 盤查軍情/);
}

async function checkEndTurnDiscard(page) {
    const hand = await page.evaluate(() => {
        const seats = Array.from({ length: 6 }, (_, i) => ({ name: 'P' + i, ai: i > 0 }));
        const g = new Fengsheng.Match(seats, 53, 14);
        g.move(0, { hero: '刀鋒' });
        while (g.turnNo === 1 && g.phase !== '棄牌') g.move(g.prompt.seat, g.bot());
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return g.players[0].hand.slice();
    });
    assert.equal(await page.$eval('#phaseStrip [aria-current]', (el) => el.textContent), '棄牌');
    assert.match(await page.$eval('#decision', (el) => el.textContent), /逐張棄置/);
    await page.click('#hand [data-card="' + hand[0] + '"]');
    const confirm = '#actions [data-choice="discard/' + hand[0] + '"]';
    await checkViewport(page, [confirm, '#actions [data-choice="pass"]']);
    await page.click(confirm);
    await page.waitForFunction(() => !game.running && game.view.phase === '棄牌');
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), hand.slice(1));
    await undoFromMenu(page);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), hand);
    await page.click('#actions [data-choice="pass"]');
    assert.equal(await page.evaluate(() => game.match.turnNo), 2);
}

async function checkRoundLimit(page, version) {
    await page.evaluate(v => {
        window.startSoloFixture(v, 133);
        const g = game.match;
        g.move(0, { hero: '老鬼' });
        while (!g.winner && g.prompt && g.actions.length < 1000) g.move(g.prompt.seat, g.bot());
        game.clearPlayback();
        game.refresh(g.view(0), true);
    }, version);
    await page.waitForSelector('#scoreDialog[open]');
    assert.equal(await page.$eval('#scores .score-banner strong', el => el.textContent), '平手');
    assert.match(await page.$eval('#scores .score-banner p', el => el.textContent), version >= 122 ?
        /個人最高己方色 2 比 2.*陣亡人數（少者勝） 2 比 2.*全隊己方色 3 比 3.*平手/ :
        /個人最高己方色 2 比 2.*全隊己方色 3 比 3.*全隊紅藍合計 5 比 5.*平手/);
    assert.match(await page.$eval('#statusLine', el => el.textContent), /平手$/);
    assert.match(await page.$eval('#round', el => el.textContent), /第 6\/6 輪/);
    await page.evaluate(() => document.getElementById('scoreDialog').close());
}

async function checkOffTurnDiscard(page) {
    const hand = await page.evaluate(() => {
        window.startSoloFixture(118, 464);
        const g = game.match;
        g.move(0, { showSoyFaction: true });
        g.move(0, { hero: '情報處長' });
        for (let n = 0; n < 150 && g.prompt; n++) {
            if (g.phase === '棄牌' && g.prompt.seat === 0 && g.turn !== 0) break;
            g.move(g.prompt.seat, g.bot());
        }
        game.clearPlayback();
        game.refresh(g.view(0), true);
        return g.players[0].hand.slice();
    });
    assert.equal(hand.length, 9);
    assert.equal(await page.evaluate(() => game.view.players.filter(p => p.role === '打醬油').length), 2);
    assert.match(await page.$eval('#decision', el => el.textContent), /棄至 8 張，還要棄 1 張/);
    assert.equal(await page.$('#actions [data-choice="pass"]'), null);
    await page.click('#handNav button:nth-child(2)');
    await page.click('#hand [data-card="' + hand[8] + '"]');
    const confirm = '#actions [data-choice="discard/' + hand[8] + '"]';
    await checkViewport(page, [confirm, '#handNav button']);
    await page.click(confirm);
    await page.waitForFunction(() => game.match.players[0].hand.length === 8);
    await undoFromMenu(page);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), hand);
    assert.equal(await page.$$eval('#handNav button', els => els.length), 2);
}

async function checkCollusion(page) {
    await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '老槍' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
    });
    const skill = '#actions [data-choice="skill/合謀"]';
    const target = '#rivals .seat.target[data-seat="1"]';
    assert.equal(await page.evaluate(() => game.view.phase), '摸牌');
    await checkViewport(page, [skill, '#actions [data-choice="pass"]']);
    await page.click('#actions [data-choice="pass"]');
    await page.waitForFunction(() => !game.running && game.view.phase === '佈局');
    const before = await page.evaluate(() => game.view.players[0].hand);
    assert.equal(before.length, 5);
    await page.click(skill);
    assert.match(await page.$eval(target, el => el.textContent), /隨機抽 1 張/);
    await page.click('#actions [data-choice="cancel"]');
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), before);
    await page.click(skill);
    await page.click(target);
    await page.waitForFunction(() => !game.showingEvent && game.view.players[0].collusionLeft === 3);
    assert.match(await page.$eval('#self .skill-uses', el => el.textContent), /合謀剩 3 次/);
    const viewport = page.viewport();
    for (const [width, height] of [[320, 568], [568, 320]]) {
        await page.setViewport({ ...viewport, width, height });
        await checkViewport(page, ['#self .skill-uses', '#actions [data-choice="cancel"]']);
        assert.ok(await page.$eval('#self .skill-uses', el =>
            el.getBoundingClientRect().right <= el.closest('.seat').getBoundingClientRect().right));
    }
    await page.setViewport(viewport);
    await page.click(target);
    await page.waitForFunction(() => !game.showingEvent && game.view.players[0].collusionLeft === 2);
    await page.click('#actions [data-choice="cancel"]');
    assert.match(await page.$eval(skill, el => el.textContent), /剩 2 次/);
    await page.click(skill);
    for (const [seat, left] of [[2, 1], [3, 0]]) {
        await page.click('#rivals .seat.target[data-seat="' + seat + '"]');
        await page.waitForFunction(n => !game.showingEvent && game.view.players[0].collusionLeft === n, {}, left);
    }
    assert.deepEqual(await page.evaluate(() => game.view.players.slice(0, 4).map(p => p.handCount)), [9, 1, 2, 2]);
    assert.equal(await page.$(skill), null);
    assert.match(await page.$eval('#self .skill-spent', el => el.textContent), /合謀已用完/);
    for (const left of [1, 2, 3]) {
        await undoFromMenu(page);
        assert.equal(await page.evaluate(() => game.view.players[0].collusionLeft), left);
    }
    await undoFromMenu(page);
    await page.waitForSelector(skill);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), before);

    // Pass through the send and contest. The discard bar must switch to seat
    // selection without showing a duplicate button for each target.
    await page.evaluate(() => {
        const g = game.match;
        while (g.prompt && g.turnNo === 1 && g.phase !== '棄牌') {
            const { seat, options } = g.prompt;
            const pick = seat === 0 && (options.find(o => o.mode === 'send') || options.find(o => o.key === 'pass'));
            if (!g.move(seat, pick ? { key: pick.key } : g.bot())) throw Error('Failed to advance to discard');
        }
        game.refresh(g.view(0), true);
    });
    assert.equal(await page.evaluate(() => game.view.phase), '棄牌');
    await page.click(skill);
    assert.deepEqual(await page.$$eval('#actions [data-choice]', els => els.map(e => e.dataset.choice)), ['cancel']);
    await page.click(target);
    await page.waitForFunction(() => !game.showingEvent && game.view.players[0].collusionLeft === 3);
    assert.equal(await page.evaluate(() => game.view.players[0].handCount), 5);
    await page.click('#actions [data-choice="cancel"]');
    assert.ok(await page.$('#actions [data-choice="pass"]'));
}

async function checkBeret(page) {
    await page.evaluate(() => {
        window.startSoloFixture(146, 118);
        const g = game.match;
        g.move(0, { hero: '貝雷帽' });
        const [beret, , target] = g.players;
        target.hand = target.hand.slice(0, 1);
        target.intel = g.pile.splice(g.pile.findIndex(id => g.cards[id].color !== '黑'), 1);
        beret.lastTheftRound = g.roundNo - 1;
        beret.lastTheftTarget = target.i;
        g.driver = g.runTurn(beret);
        g.resume();
        game.refresh(g.view(0), true);
    });
    const sameSeat = '#rivals .seat.target[data-seat="2"]';
    for (const skill of ['妙手', '偷天']) {
        const prompt = await page.$eval('#decision', el => el.textContent);
        assert.ok(prompt.startsWith('【' + skill + '】'));
        assert.doesNotMatch(prompt, /至少兩張|不能再拿/);
        await page.$eval(sameSeat, seat => {
            seat.click();
            game.clearPlayback();
            game.refresh(game.match.view(0), true);
        });
    }
    assert.deepEqual(await page.evaluate(() => [game.view.players[2].handCount, game.view.players[2].intel]), [0, []]);

    // Ordinary deal after the pool has been unloaded. The only true intel is
    // blue, on a teammate. Seat 2 has hand cards but no intel.
    await page.evaluate(() => {
        window.startSoloFixture(123, 70);
        const g = game.match;
        g.move(0, { hero: '貝雷帽' });
        // Return seat 7's blue direct unchanged.
        const play = key => {
            if (!g.move(g.prompt.seat, { key })) throw Error('Could not set up 偷天: ' + key);
        };
        // Skip any optional skills before the send.
        while (!g.prompt.options.some(o => o.key === 'send/51')) play('pass');
        for (const key of ['send/51', '6', 'reject']) play(key);
        while (g.prompt && g.turnNo === 1) play('pass');
        game.refresh(g.view(0), true);
    });
    const ally = '#rivals .seat.target[data-seat="7"]';
    const rival = '#rivals .seat.target[data-seat="2"]';
    await checkViewport(page, [rival, '#actions [data-choice="pass"]']);
    assert.match(await page.$eval('#decision', el => el.textContent), /妙手.*至少兩張/);
    assert.match(await page.$eval(rival, el => el.textContent), /隨機抽 2 張/);
    await page.click(rival);
    await page.waitForFunction(() => !game.showingEvent && game.view.prompt.startsWith('【偷天】'));
    assert.match(await page.$eval(ally, el => el.textContent), /取真情報/);
    assert.equal(await page.$(rival), null);
    await page.click(ally);
    await page.waitForFunction(() => !game.running && game.view.phase === '佈局');
    const counts = () => page.evaluate(() => {
        const [beret, , rival, , , , , ally] = game.view.players;
        return [beret.handCount, rival.handCount, ally.handCount, ally.intel];
    });
    assert.deepEqual(await counts(), [8, 1, 6, []]);
    await undoFromMenu(page);
    assert.deepEqual(await counts(), [5, 1, 6, [51]]);
    await undoFromMenu(page);
    await page.waitForSelector(rival);
    assert.deepEqual(await counts(), [3, 3, 6, [51]]);

    await page.evaluate(() => {
        game.match.players[0].intel = [FengshengData.roseMarkers[0][0], 6];
    });
    await page.click('#actions [data-choice="pass"]');
    assert.match(await page.$eval('#self .seat.target', el => el.textContent), /燒普通黑/);
    await page.click('#self .seat.target');
    await page.waitForFunction(() => !game.showingEvent && game.view.phase === '佈局');
    assert.ok(await page.evaluate(() => game.view.players[0].intel.length === 1 &&
        game.view.players[0].intel[0] === FengshengData.roseMarkers[0][0]));
    assert.deepEqual(await counts(), [5, 3, 6, [51]]);
}

async function checkPerfumeDraw(page) {
    const badge = '#self .perfume-status';
    const { old, incoming } = await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '致命香水' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        return { old: [...game.match.players[0].hand], incoming: game.match.pile.slice(-4).reverse() };
    });
    assert.equal(old.length, 3);
    // Her first draw is four cards, but only the three starting cards can be discarded.
    assert.match(await page.$eval('#decision', el => el.textContent), /調香.*至多 3 張/);
    assert.match(await page.$eval(badge, el => el.textContent), /補牌剩 2 次.*下次摸 4 張/);
    const keep = '#actions [data-choice="pass"]', discard = '#actions [data-choice="discard/' + old[0] + '"]';
    const viewport = page.viewport();
    for (const size of [{ width: 568, height: 320 }, { width: 320, height: 568 }, viewport]) {
        await page.setViewport({ ...viewport, ...size });
        await checkViewport(page, ['#hand [data-card]', badge, keep]);
    }
    await page.click('#hand [data-card="' + old[0] + '"]');
    await checkViewport(page, [discard, keep]);
    await page.click(discard);
    await page.waitForFunction(() => game.view.prompt.includes('已棄 1 張'));
    await page.click(keep);
    await page.waitForFunction(() => game.view.phase === '佈局');
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), [...old.slice(1), ...incoming]);
    const interfere = () => page.evaluate(() => {
        game.clearPlayback();
        const g = game.match;
        g.driver = g.afterInterference(g.players[0], { sender: 0 }, '調包');
        g.resume();
        game.refresh(g.view(0), true);
    });
    await interfere();
    assert.match(await page.$eval('#decision', el => el.textContent), /調香.*至多 5 張/);
    assert.match(await page.$eval(badge, el => el.textContent), /補牌剩 1 次.*下次摸 3 張/);
    await page.click('#self .seat-title');
    assert.match(await page.$eval('#detail .skill-list', el => el.textContent), /本輪干擾摸牌剩 1 次.*下次摸牌階段摸 3 張/);
    const skill = '#detail [data-skill-key="攻守兼備"]';
    const brief = await page.$eval(skill, el => el.textContent);
    assert.match(brief, /前兩次成功干擾.*依序摸 5 張、4 張.*自己的回合開始時重置/);
    await page.click(skill);
    await page.evaluate(() => game.detail(game.seat));
    assert.match(await page.$eval(skill, el => el.textContent), /本輪干擾摸牌剩 1 次.*第一次摸 5 張.*第二次摸 4 張.*手牌已滿也計次/);
    await page.click(skill);
    assert.equal(await page.$eval(skill, el => el.textContent), brief);
    await page.click('#detailDialog [data-close]');
    await page.click(keep);
    await page.waitForFunction(() => !game.running);
    assert.equal(await page.evaluate(() => game.view.players[0].hand.length), 11);
    await interfere();
    assert.match(await page.$eval('#decision', el => el.textContent), /調香.*至多 4 張/);
    assert.match(await page.$eval(badge, el => el.textContent), /補牌剩 0 次.*下次摸 3 張/);
    await page.click(keep);
    await page.waitForFunction(() => !game.running);
    assert.equal(await page.evaluate(() => game.view.players[0].hand.length), 15);
    await interfere();
    assert.equal(await page.evaluate(() => game.view.prompt), '');
    assert.equal(await page.evaluate(() => game.view.events.filter(e => e.skill === '攻守兼備').length), 2);
    const earlier = await page.evaluate(() => {
        const before = game.presentedId;
        game.presentedId = game.view.events.find(e => e.skill === '攻守兼備').id;
        const first = game.seatAtEvent(game.view.players[0]).perfumeInterferences;
        game.presentedId = before;
        return first;
    });
    assert.equal(earlier, 1);
}

async function checkPrivateProbe(page) {
    const card = await page.evaluate(() => {
        const lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 14);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        for (const p of g.players) p.hand = [];
        const kind = g.players[1].role === '潛伏戰線' ? 'redDraw' : 'blueDraw';
        const probe = g.cards.find((c) => c.probe === kind);
        g.players[0].hand = [probe.id, g.cards.find((c) => c.name === '直達情報').id];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return probe.id;
    });
    await page.click('#hand [data-card="' + card + '"]');
    await page.click('#actions [data-choice="use/試探/' + card + '"]');
    assert.match(await page.$eval('#decision', (el) => el.textContent), /只有你看得到試探條件和結果/);
    await page.click('.seat.target[data-seat="1"]');
    const result = await page.evaluate(() => {
        const g = game.match, target = g.players[1];
        const events = g.events.filter((e) => e.as === '試探' || e.kind === 'probe');
        const read = () => {
            game.renderPredictions();
            const status = [...document.querySelectorAll('#predictionRows tr')].find((r) =>
                r.querySelector('.prediction-seat').textContent.startsWith('2 號')).querySelector('.prediction-status').textContent;
            game.openHistory();
            const log = events.map((e) => document.querySelector('.history-row[data-event-id="' + e.id + '"]').lastChild.textContent);
            document.getElementById('logDialog').close();
            return { status, badge: document.querySelector('#rivals [data-seat="1"] .identity').textContent, log };
        };
        game.clearPlayback();
        game.refresh(g.view(0), true);
        const actor = read();
        game.presentedId = events[0].id;
        const earlyMarker = game.seatAtEvent(game.view.players[1]).probeResult;
        game.renderPredictions();
        const earlyStatus = document.querySelector('#predictionRows .prediction-status').textContent;
        game.syncRoom({ ...g.view(2), round: 91 }, 2);
        clearTimeout(game.botTimer);
        return { actor, observer: read(), earlyMarker, earlyStatus, camp: target.camp, role: target.role };
    });
    assert.equal(result.actor.status, '私查確認・' + result.camp);
    assert.equal(result.actor.badge, result.actor.status);
    assert.ok(result.actor.log.every((s) => s.startsWith('【僅你可見】') && s.includes(result.role)));
    assert.equal(result.earlyMarker, undefined);
    assert.doesNotMatch(result.earlyStatus + result.observer.status + result.observer.badge, /私查確認|已公開/);
    assert.deepEqual(result.observer.log, ['刀鋒對黑玫瑰使用【試探】', '對黑玫瑰的【試探】已結算']);
}

async function checkConditionalProbe(page) {
    const ready = () => page.waitForFunction(() => !game.running && !game.items.length);
    const start = await page.evaluate(() => {
        window.startSoloFixture(80);
        game.choose({ showAllFactions: false });
        game.choose({ hero: '小馬哥' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        return game.view.players[0].hand;
    });
    const face = '#hand [data-card="69"]';
    assert.match(await page.$eval(face, b => b.getAttribute('aria-label')), /軍情補給.*軍情處.*摸一張/);
    await checkViewport(page, [face + ' .fs-card-title', face + ' .fs-probe-hint']);
    await page.click(face);
    const recast = '#actions [data-choice="recast/69"]';
    await checkViewport(page, [recast]);
    assert.match(await page.$eval(recast, b => b.textContent), /重鑄.*棄.*摸一張/);
    await page.click(recast);
    await ready();
    assert.equal(await page.evaluate(() => game.view.events.at(-1).text), '小馬哥重鑄了一張【試探】');
    assert.equal(await page.evaluate(() => game.view.players[0].hand.length), start.length);
    assert.equal(await page.$('.seat.target'), null);
    await undoFromMenu(page);
    await ready();
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), start);
    await page.click('#rivals [data-mark-seat="1"]');
    await page.click('#campDialog [data-mark="軍情處"]');
    await page.click(face);
    const use = '#actions [data-choice="use/試探/69"]';
    assert.match(await page.$eval(use, b => b.textContent), /軍情補給.*軍情處.*摸一張/);
    await page.click(use);
    assert.match(await page.$eval('#decision', el => el.textContent), /軍情補給.*軍情處.*摸一張/);
    await page.click('#rivals .seat.target[data-seat="1"]');
    await ready();
    assert.equal(await page.evaluate(() => game.predictionsAtEvent()[1].軍情處), 1);
    await page.click('#rivals [data-mark-seat="1"]');
    await page.click('#campDialog [data-mark=""]');
    assert.equal(await page.evaluate(() => game.predictionsAtEvent()[1].軍情處), 0);
    assert.match(await page.$eval('#rivals [data-seat="1"] .identity', e => e.textContent), /私查排除/);
    await page.click('#predictionBtn');
    assert.match(await page.$eval('#predictionRows tr:first-child', el => el.textContent), /私查排除/);
    await page.click('#predictionDialog [data-close]');
    const logs = await page.evaluate(() => {
        const probeLog = () => game.historyEvents().filter(e => e.as === '試探' || e.kind === 'probe').reverse().map(e => e.text);
        const mine = probeLog();
        const end = game.presentedId;
        game.presentedId = game.view.events.find(e => e.kind === 'probe').id - 1;
        const before = game.predictionsAtEvent()[1].軍情處;
        game.presentedId = end;
        game.syncRoom({ ...game.match.view(2), round: 92 }, 2);
        clearTimeout(game.botTimer);
        return { mine, before, others: probeLog() };
    });
    assert.ok(logs.before > 0);
    assert.match(logs.mine[0], /軍情補給/);
    assert.match(logs.mine[1], /沒有反應.*不是【軍情處】/);
    assert.deepEqual(logs.others, ['小馬哥對大美女使用【試探】', '大美女沒有反應']);

    // Keep the kind and action visible even when the full description is collapsed.
    const viewport = page.viewport();
    await page.setViewport({ ...viewport, width: 320, height: 568 });
    await page.evaluate(() => {
        window.startSoloFixture(80);
        game.choose({ showAllFactions: false });
        game.choose({ hero: '六姐' });
        game.clearPlayback();
        const g = game.match, six = g.players[0];
        six.hand = [63, 64, 65, 66, 18, 68, 71, 74];
        g.prompt.options = g.buildPlayOptions(six);
        game.refresh(g.view(0), true);
    });
    assert.deepEqual(await page.$$eval('#hand [data-probe] .fs-card-title', els => els.slice(0, 4).map(el => el.textContent)),
        ['潛伏補給', '盤查潛伏', '軍情補給', '盤查軍情']);
    await page.click('#hand [data-card="64"]');
    await checkViewport(page, ['#hand .fs-probe-hint', '#actions [data-choice="use/試探/64"]', '#actions [data-choice="recast/64"]']);
    await page.setViewport(viewport);
    await page.click('#hand [data-card="18"]');
    assert.equal(await page.$('#actions [data-choice="recast/18"]'), null);
    assert.match(await page.$eval('#actions [data-choice="use/試探/18"]', b => b.textContent), /探底.*私查陣營.*不摸棄/);
    await page.click('#actions [data-choice="use/試探/18"]');
    await page.click('#rivals .seat.target[data-seat="1"]');
    await ready();
    assert.equal(await page.evaluate(() => game.predictionsAtEvent()[1].打醬油), 1);
    assert.equal(await page.evaluate(() => game.view.players[1].handCount), 3);
    assert.match(await page.$eval('#decision', e => e.textContent), /拷問/);
}

async function checkFactionProbe(page) {
    const { card, target, observer } = await page.evaluate(() => {
        window.startSoloFixture(79);
        game.choose({ showAllFactions: false });
        game.choose({ hero: '小馬哥' });
        game.clearPlayback();
        const g = game.match;
        const actor = g.players[0];
        const target = g.players.find(p => p.role === '打醬油' && !g.hasSkill(p, '城府') && !g.hasSkill(p, '就計'));
        const card = g.cards.find(c => c.name === '試探').id;
        actor.hand = [card, g.cards.find(c => c.name === '直達情報').id];
        target.hand = [];
        g.prompt.options = g.buildPlayOptions(actor);
        game.refresh(g.view(actor.i), true);
        return { card, target: target.i, observer: g.players.find(p => p !== actor && p !== target).i };
    });
    const face = '#hand [data-card="' + card + '"]';
    assert.match(await page.$eval(face + ' .fs-card-sub', el => el.textContent), /私下查看他的陣營（潛伏戰線、軍情處或打醬油）/);
    await page.click(face);
    await page.click('#actions [data-choice="use/試探/' + card + '"]');
    assert.match(await page.$eval('#decision', el => el.textContent), /只有你會得知他的陣營/);
    const actions = await page.evaluate(() => game.match.actions.length);
    await page.click('#rivals .seat.target [data-mark-seat="' + target + '"]');
    await page.click('#campDialog [data-mark="軍情處"]');
    assert.equal(await page.evaluate(() => game.match.actions.length), actions);
    assert.equal(await page.evaluate(i => game.predictionsAtEvent()[i].軍情處, target), 1);
    await page.click('#rivals .seat.target[data-seat="' + target + '"]');
    await page.waitForFunction(() => !game.running && !game.items.length);
    assert.equal(await page.evaluate(i => game.predictionsAtEvent()[i].軍情處, target), 1);
    await page.click('#rivals [data-mark-seat="' + target + '"]');
    assert.match(await page.$eval('#campReading', e => e.textContent), /私查確認・醬油/);
    await page.click('#campDialog [data-mark=""]');
    assert.equal(await page.evaluate(i => game.predictionsAtEvent()[i].打醬油, target), 1);
    assert.ok(await page.$('#rivals [data-mark-seat="' + target + '"]'));
    await page.evaluate(() => game.openHistory());
    const privateReport = await copyReport(page);
    await page.click('#logDialog [data-close]');
    await page.evaluate(() => {
        game.presentedId = game.view.events.find(e => e.kind === 'probe').id - 1;
        game.openHistory();
    });
    const beforeResult = await copyReport(page);
    await page.click('#logDialog [data-close]');
    const result = await page.evaluate(({ target, observer }) => {
        const badge = () => document.querySelector('#rivals [data-seat="' + target + '"] .identity').textContent;
        const result = () => game.view.events.find(e => e.kind === 'probe').text;
        const mine = [badge(), result()];
        game.syncRoom({ ...game.match.view(observer), round: 91 }, observer);
        clearTimeout(game.botTimer);
        game.openHistory();
        return { mine, other: [badge(), result()] };
    }, { target, observer });
    assert.match(result.mine[0], /私查確認/);
    assert.match(result.mine[1], /僅你可見.*陣營是【打醬油】/);
    assert.doesNotMatch(result.other[0], /私查確認|已公開/);
    assert.match(result.other[1], /^對.+的【試探】已結算$/);
    const publicReport = await copyReport(page);
    assert.ok(privateReport.includes(result.mine[1]) && !beforeResult.includes(result.mine[1]));
    assert.ok(publicReport.includes(result.other[1]) && !publicReport.includes(result.mine[1]));
    await page.click('#logDialog [data-close]');
}

async function checkBurnRescue(page, selfRescue = false) {
    const burn = await page.evaluate((selfRescue) => {
        const lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 14);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const blacks = g.cards.filter((c) => c.name === '直達情報' && c.color === '黑');
        const burn = g.cards.find((c) => c.name === '燒毀').id;
        g.players[0].hand = [blacks[2].id, burn];
        g.players[selfRescue ? 0 : 1].intel = [blacks[0].id, blacks[1].id];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        for (const [seat, key] of [[0, 'send/' + blacks[2].id], [0, '1'], [1, selfRescue ? 'reject' : 'accept'], [0, 'pass']]) {
            if (!g.move(seat, { key })) throw Error('Expected rescue setup move ' + key);
        }
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return burn;
    }, selfRescue);
    const decision = await page.$eval('#decision', (el) => el.textContent);
    assert.match(decision, /3 張黑情報.*燒毀/);
    if (selfRescue) assert.match(decision, /自救/);
    await page.click('#actions [data-choice="rescue/' + burn + '"]');
    const result = await page.evaluate((selfRescue) => {
        const g = game.match, victim = g.players[selfRescue ? 0 : 1];
        return [victim.alive, g.intelCount(victim, '黑'), g.view(2).players[victim.i].role, g.players[0].hand.length];
    }, selfRescue);
    assert.deepEqual(result, [true, 2, null, 0]);
}

async function checkResponseOrder(page) {
    const scenario = await page.evaluate(() => {
        const lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 4);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const intel = g.cards.find((c) => c.name === '燒毀' && c.color === '紅').id;
        const counter = g.cards.find((c) => c.name === '識破').id;
        const [a, b] = g.cards.filter((c) => c.name === '截獲');
        g.players[0].hand = [intel, counter];
        g.players[3].hand = [a.id];
        g.players[4].hand = [b.id];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        for (const [seat, key] of [[0, 'send/' + intel], [0, '1'], [1, 'accept'], [3, 'intercept/' + a.id], [4, 'intercept/' + b.id]]) {
            if (!g.move(seat, { key })) throw Error('unexpected seat ' + seat + ' for ' + key);
        }
        game.reset();
        game.match = g;
        game.seat = 5;
        game.refresh(g.view(5), true);
        const hidden = !!document.querySelector('#transitPanel .cipher-back');
        const pending = document.querySelector('#transitPanel strong').textContent;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return { hidden, pending, counter, intel };
    });
    assert.ok(scenario.hidden);
    assert.match(scenario.pending, /等待回應/);
    assert.match(await page.$eval('#responseOrder', (el) => el.textContent), /小馬哥的【截獲】 → 六姐的【截獲】 → 黑玫瑰收件/);
    assert.equal(await page.$eval('#phaseStrip [aria-current]', (el) => el.textContent), '回應');
    await page.click('#hand [data-card="' + scenario.counter + '"]');
    assert.match(await page.$eval('#decision', (el) => el.textContent), /回應小馬哥的【截獲】/);
    await page.click('#actions [data-choice="shipo/' + scenario.counter + '"]');
    const result = await page.evaluate((intel) => ({
        received: game.match.players.filter((p) => p.intel.includes(intel)).map((p) => p.hero),
        showing: document.querySelector('#responseOrder').textContent,
        visible: !document.querySelector('#responseOrder').hidden,
        fits: document.documentElement.scrollWidth <= innerWidth
    }), scenario.intel);
    assert.deepEqual(result.received, ['六姐']);
    assert.ok(result.visible && result.fits);
    assert.match(result.showing, /刀鋒的【識破】 → 小馬哥的【截獲】/);
}

async function checkDirectSendAndSwap(page) {
    const { direct, swap, earlier, color, newColor } = await page.evaluate(() => {
        const lineup = ['刀鋒', '黑玫瑰', '禮服蒙面人', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 14);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const color = FengshengData.campColors[g.players[2].role];
        const direct = g.cards.find((c) => c.name === '直達情報' && c.color === color).id;
        const swap = g.cards.find((c) => c.name === '調包' && c.color !== color && c.color !== '黑').id;
        const earlier = g.cards.filter((c) => c.color === color && c.id !== direct).slice(0, 2).map((c) => c.id);
        g.players[2].intel = earlier.slice();
        g.players[0].hand = [direct, swap];
        g.players[2].hand = [g.cards.find((c) => c.name === '破譯' && !earlier.includes(c.id)).id];
        g.players[3].hand = [g.cards.find((c) => c.name === '調包' && c.color === '藍' && c.id !== swap && !earlier.includes(c.id)).id];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return { direct, swap, earlier, color, newColor: g.cards[swap].color };
    });
    await page.click('#rulesBtn');
    const rules = await page.$eval('#rulesDialog', (el) => el.innerText);
    assert.match(rules, /選收或拒/);
    assert.match(rules, /一整圈都略過/);
    assert.doesNotMatch(rules, /鎖定|識破|強制收下/);
    await page.click('#rulesDialog [data-close]');
    await page.click('#hand [data-card="' + direct + '"]');
    const sendingHint = await page.$eval('#decision', (e) => e.textContent);
    assert.match(sendingHint, /只有你知道情報顏色，收件人看不到/);
    assert.match(sendingHint, /他可以收下或拒收/);
    assert.ok((await page.$eval('.seat.target[data-seat="2"] .seat-status', (e) => e.textContent)).includes('若收下：' + color + ' 2 → 3'));
    await page.click('.seat.target[data-seat="2"]');
    const receiving = await page.evaluate(() => {
        const g = game.match;
        game.clearPlayback();
        game.seat = 2;
        game.refresh(g.view(2), true);
        clearTimeout(game.botTimer);
        const labels = ['accept', 'reject'].map((key) =>
            document.querySelector('#actions [data-choice="' + key + '"]').textContent);
        const hidden = !!document.querySelector('#transitPanel .cipher-back') &&
            document.getElementById('deskStatus').textContent === '收件人 禮服蒙面人 · 顏色未知';
        const pending = document.querySelector('#transitPanel').innerText;
        if (!g.move(2, { key: 'poyi/' + g.players[2].hand[0] })) throw Error('missing decrypt');
        game.refresh(g.view(2), true);
        const known = document.querySelector('#transitPanel').innerText;
        if (!g.move(2, { key: 'accept' })) throw Error('missing voluntary receipt');
        const v = g.view(3), blindSwap = g.players[3].hand[0];
        game.seat = 3;
        game.refresh(v, true);
        clearTimeout(game.botTimer);
        const handSelector = '#hand [data-card="' + blindSwap + '"]';
        document.querySelector(handSelector).click();
        const blindPreview = document.querySelector('#transitPanel [data-field="intel"]').textContent;
        // Rejoin a room whose worker already created this prompt with the old caption.
        const oldEffect = '換入你的藍情報，仍由禮服蒙面人待收';
        const options = v.options.map((o) => o.card === blindSwap ?
            { ...o, preview: undefined, label: '【調包】' + oldEffect, effect: oldEffect } : o);
        game.syncRoom({ ...v, round: 1, options }, 3);
        clearTimeout(game.botTimer);
        const blindButton = document.querySelector('#actions [data-choice="swap/' + blindSwap + '"]').textContent;
        const blindFace = document.querySelector(handSelector + ' .fs-card-sub').textContent;
        if (!g.move(3, { key: 'pass' })) throw Error('missing swap decision');
        game.seat = 0;
        game.refresh(g.view(0), true);
        return { labels, hidden, pending, known, blindPreview, blindButton, blindFace, won: !!g.winner, intel: g.players[2].intel.slice() };
    });
    assert.deepEqual(receiving.labels, ['收下（進入爭奪）', '拒收，收件人從禮服蒙面人改為刀鋒（發報者）']);
    assert.ok(receiving.hidden);
    assert.match(receiving.pending, /若拒收，收件人改為刀鋒（發報者）/);
    assert.match(receiving.pending, /顏色未知/);
    assert.doesNotMatch(receiving.pending, /收下後的張數/);
    assert.ok(receiving.known.includes('你：' + color + ' 2 → 3（' + color + '方獲勝）'));
    assert.equal(receiving.blindPreview, '顏色未知 → 藍情報（真情報）');
    assert.equal(receiving.blindFace, '原情報：顏色未知 → 換入你的藍情報，仍由禮服蒙面人待收');
    assert.equal(receiving.blindButton, '【調包】' + receiving.blindFace);
    assert.ok(!receiving.won);
    assert.deepEqual(receiving.intel, earlier);
    assert.equal(await page.$eval('#phaseStrip [aria-current]', (e) => e.textContent), '爭奪');
    assert.ok(await page.$eval('#responseOrder', (e) => e.hidden));
    await page.click('#hand [data-card="' + swap + '"]');
    const original = color + '情報（真情報）【直達情報】';
    const effect = '原情報：' + original + ' → 換入你的' + newColor + '情報，仍由禮服蒙面人待收';
    assert.equal(await page.$eval('#actions [data-choice="swap/' + swap + '"]', (el) => el.textContent), '【調包】' + effect);
    assert.equal(await page.$eval('#hand [data-card="' + swap + '"] .fs-card-sub', (el) => el.textContent), effect);
    const preview = await page.$eval('#transitPanel', (box) => box.innerText);
    assert.match(preview, /出牌預覽/);
    assert.ok(preview.includes(original + ' → ' + newColor + '情報（真情報）'));
    assert.ok(preview.includes('禮服蒙面人：' + newColor + ' 0 → 1'));
    await page.click('#actions [data-choice="swap/' + swap + '"]');
    const result = await page.evaluate(() => ({
        received: game.match.players[2].intel,
        swapped: game.match.events.find((e) => e.kind === 'swap'),
        won: !!game.match.winner,
        cap: document.querySelector('#handCount').textContent
    }));
    assert.deepEqual(result.received, [...earlier, swap]);
    assert.ok(!result.won);
    assert.equal(result.swapped.discarded, direct);
    assert.equal(result.swapped.card, undefined);
    assert.match(result.cap, /0 \/ 6 張/);
    const changed = await page.evaluate(() => {
        const g = game.match;
        game.clearPlayback();
        game.seat = 4;
        game.refresh(g.view(4), true);
        clearTimeout(game.botTimer);
        const history = game.view.rolePredictions;
        const id = g.events.find((e) => e.kind === 'intel' && e.card === g.players[2].intel.at(-1)).id;
        return history.some((frame) => frame.id === id) && game.view.players[0].role == null;
    });
    assert.ok(changed, 'the swap changes the private forecast even though the swapper has not been probed');
    await checkPredictions(page);
}

async function checkBladeSeal(page) {
    const { direct, swap, lure, intercept, responder } = await page.evaluate(() => {
        window.startSoloFixture();
        game.choose({ hero: '刀鋒' });
        game.clearPlayback();
        const g = game.match;
        if (g.players[0].hand.length !== 6) throw Error('刀鋒 should draw three with 精明 after the opening deal');
        const card = name => g.cards.find(c => c.name === name).id;
        const direct = card('直達情報'), swap = card('調包'), lure = card('調虎離山'), intercept = card('截獲');
        g.players.forEach(p => { p.hand = []; });
        g.players[0].hand = [direct];
        // Use a second human for the response UI. BOT prompts are private since v87.
        const responder = g.players.find(p => p.i > 1 && p.role !== '打醬油');
        responder.ai = false;
        responder.hand = [swap, lure, intercept];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.refresh(g.view(0), true);
        return { direct, swap, lure, intercept, responder: responder.i };
    });
    const handCard = id => '#hand [data-card="' + id + '"]';
    await page.click(handCard(direct));
    assert.match(await page.$eval('#decision', el => el.textContent), /點選收件人後.*密令/);
    await page.click('.seat.target[data-seat="1"]');
    assert.deepEqual(await page.$$eval('#actions [data-choice]', els => els.map(el => el.dataset.choice)), ['seal', 'unlocked', 'cancel']);
    assert.equal(await page.$eval('#actions [data-choice="seal"]', el => el.textContent), '下達密令');
    await page.click('#actions [data-choice="seal"]');
    await page.evaluate(seat => {
        game.clearPlayback();
        game.seat = seat;
        game.refresh(game.match.view(seat), true);
        clearTimeout(game.botTimer);
    }, responder);
    assert.match(await page.$eval('#transitPanel', el => el.innerText), /【密令】不可拒收，可截獲/);
    assert.match(await page.$eval('#transitPanel', el => el.innerText), /暗牌/);
    for (const id of [swap, lure]) {
        assert.match(await page.$eval(handCard(id) + '.inactive', el => el.textContent), /密令/);
    }
    assert.ok(await page.$('#actions [data-choice="intercept/' + intercept + '"]'));
}

async function checkLureContest(page) {
    await page.evaluate(() => {
        window.startSoloFixture(146, 118);
        const g = game.match;
        g.move(0, { hero: '老鬼' });
        const [holder, attacker, helper] = g.players, sender = g.players[7];
        for (const p of g.players) p.hand = [];
        attacker.ai = helper.ai = false;
        sender.hand = [18];
        holder.hand = [13];
        attacker.hand = [12];
        helper.hand = [254];
        g.turn = sender.i;
        g.driver = g.transmitIntel(sender, 18);
        g.resume();
        if (!g.move(0, { key: 'accept' }) || !g.move(1, { key: 'lure/12/0' }) || !g.move(2, { key: 'pass' })) throw Error('未進入反調虎');
        game.refresh(g.view(0), true);
    });
    assert.equal(await page.$('#transitPanel [data-field="lureContest"]'), null);
    assert.match(await page.$eval('#transitPanel', el => el.innerText), /密電.*暗牌/);
    const defend = '#actions [data-choice="counterLure/13/0"]';
    assert.match(await page.$eval(defend, el => el.textContent), /反調虎.*老鬼/);
    await page.$eval(defend, button => {
        button.click();
        game.clearPlayback();
        game.seat = 2;
        game.refresh(game.match.view(2), true);
        clearTimeout(game.botTimer);
    });
    assert.equal(await page.$('#transitPanel [data-field="lureContest"]'), null);
    const attack = '#actions [data-choice="lure/254/0"]';
    assert.match(await page.$eval(attack, el => el.textContent), /追加調虎/);
    await page.$eval(attack, button => {
        if (!game.match.move(2, { key: button.dataset.choice })) throw Error('未能追加調虎');
        game.clearPlayback();
        game.refresh(game.match.view(2), true);
        clearTimeout(game.botTimer);
    });
    const plays = await page.evaluate(() => game.view.events.filter(e => e.lureContest));
    assert.deepEqual(plays.map(e => e.kind), ['card', 'card', 'card']);
    assert.deepEqual(plays.filter(e => e.nextRecipient != null).map(e => e.nextRecipient), [1]);
    assert.match(plays.at(-1).text, /【追加調虎】，收件人從老鬼改為/);
    for (const play of plays) assert.doesNotMatch(play.text, /\d+\s*比\s*\d+|調虎\s*\d+\s*張/);
}

async function checkRecipientPreview(page) {
    const cards = await page.evaluate(() => {
        const lineup = ['貝雷帽', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 11);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const intel = g.cards.find((c) => c.delivery === '文本' && c.color === '黑').id;
        const cipher = g.cards.find((c) => c.name === '試探' && c.color === '黑').id;
        const lure = g.cards.find((c) => c.name === '調虎離山' && c.color === '紅').id;
        const intercept = g.cards.find((c) => c.name === '截獲' && c.color === '藍').id;
        const reverse = g.cards.find((c) => c.name === '退回' && c.color === '紅').id;
        const previous = g.cards.filter((c) => c.color === '黑' && c.id !== intel && c.id !== cipher).map((c) => c.id);
        g.players[0].hand = [intel, cipher];
        g.players[1].intel = previous.slice(0, 2);
        g.players[2].intel = previous.slice(2, 3);
        g.players[2].hand = [reverse];
        g.players[3].hand = [lure, intercept, ...g.cards.filter((c) => c.name === '試探' && c.color === '紅').slice(0, 4).map((c) => c.id)];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return { intel, cipher, lure, intercept, reverse };
    });
    const decision = () => page.$eval('#decision', (el) => el.textContent);
    await page.click('#hand [data-card="' + cards.cipher + '"]');
    assert.match(await decision(), /密電發出時，只有你知道情報顏色，下家看到的是牌背/);
    await page.click('#actions [data-choice="sendDirect/' + cards.cipher + '"]');
    assert.match(await decision(), /【換日】會公開顏色/);
    await page.click('#actions [data-choice="cancel"]');
    await page.click('#hand [data-card="' + cards.intel + '"]');
    assert.doesNotMatch(await decision(), /只有你知道情報顏色/);
    await page.click('#actions [data-choice="send/' + cards.intel + '"]');
    await page.evaluate(() => {
        game.clearPlayback();
        game.seat = 1;
        game.refresh(game.match.view(1), true);
        clearTimeout(game.botTimer);
    });
    const read = (key) => page.$eval('#transitPanel [data-field="' + key + '"]', (el) => el.textContent);
    assert.equal(await read('count'), '你：黑 2 → 3（瀕死，可用【燒毀】求援）');
    await page.evaluate(() => {
        if (!game.match.move(1, { key: 'accept' })) throw Error('expected receipt choice');
        game.seat = 3;
        game.refresh(game.match.view(3), true);
        clearTimeout(game.botTimer);
    });
    const originalViewport = page.viewport();
    for (const [width, height, collapsed] of [
        [1366, 650, false], [1280, 600, false], [1024, 576, false], [390, 844, false],
        [360, 640, true], [844, 390, true], [667, 375, true], [320, 568, true]
    ]) {
        await page.setViewport({ ...originalViewport, width, height });
        await page.waitForFunction((collapsed) => document.getElementById('deskZone').hasAttribute('popover') === collapsed, {}, collapsed);
        await checkViewport(page, ['.seat', '#hand [data-card]', '#actions button', collapsed ? '#deskSummary' : '#transitPanel [data-field="recipient"]']);
        if (collapsed) {
            assert.match(await page.$eval('#deskSummary', (el) => el.textContent), /黑玫瑰 · 黑情報/);
            await page.click('#deskSummary');
            await checkViewport(page, ['#deskZone:popover-open .desk-close', '#transitPanel [data-field="count"]']);
            await page.click('.desk-close');
        }
    }
    await page.setViewport(originalViewport);
    for (const [card, target, count] of [
        [cards.intercept, '你（六姐）', '你：黑 0 → 1'], [cards.lure, '老金', '老金：黑 1 → 2']
    ]) {
        await page.click('#hand [data-card="' + card + '"]');
        assert.equal(await read('recipient'), '黑玫瑰 → ' + target);
        assert.equal(await read('intel'), '黑情報（假情報）');
        assert.equal(await read('count'), count);
    }
    await page.evaluate((id) => {
        if (!game.match.move(3, { key: 'lure/' + id + '/1' })) throw Error('expected redirected receipt');
        game.refresh(game.match.view(3), true);
        clearTimeout(game.botTimer);
    }, cards.lure);
    assert.equal(await read('recipient'), '老金');
    assert.equal(await page.$eval('.intel-trail li', (el) => el.textContent), '你（六姐）【調虎離山】 黑玫瑰 → 老金');
    assert.equal(await read('count'), '老金：黑 1 → 2');
    await page.evaluate((id) => {
        if (!game.match.move(2, { key: 'tuihui/' + id })) throw Error('expected reversal');
        game.refresh(game.match.view(3), true);
        clearTimeout(game.botTimer);
        game.openHistory();
    }, cards.reverse);
    assert.deepEqual(await page.$$eval('.intel-trail li', (rows) => rows.map((r) => r.textContent)),
        ['你（六姐）【調虎離山】 黑玫瑰 → 老金', '老金【退回】 老金 → 貝雷帽']);
    for (const name of ['調虎離山', '退回']) {
        const rows = await page.$$eval('.history-row', (els, name) => els.filter((el) => el.textContent.includes('【' + name + '】')).length, name);
        assert.equal(rows, 1);
    }
    await page.click('#logDialog [data-close]');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

async function checkSpentSkill(page) {
    const card = await page.evaluate(() => {
        window.startSoloFixture(Fengsheng.currentRulesVersion);
        game.choose({ hero: '老鬼' });
        const p = game.match.players[0];
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        return p.hand.find((id) => game.cards[id].color !== '黑');
    });
    await page.click('#actions [data-choice="skill/鬼手"]');
    assert.match(await page.$eval('#decision', e => e.textContent), /其他存活角色/);
    assert.equal(await page.$('#self .seat.target'), null);
    await page.click('#rivals .seat.target[data-seat="1"]');
    await page.click('#hand [data-card="' + card + '"]');
    await page.click('#actions [data-choice="' + card + '"]');
    await page.waitForFunction(() => !game.running && game.items.length === 0);
    assert.deepEqual(await page.evaluate(() => game.view.players.slice(0, 2).map(p => p.intel)), [[], [card]]);
    const previous = page.viewport();
    await page.setViewport({ ...previous, width: 320, height: 568 });
    await page.waitForSelector('#self .skill-spent', { visible: true });
    assert.equal(await page.$eval('#self .skill-spent', (e) => e.textContent), '鬼手已使用');
    await page.click('#inspectBtn');
    assert.match(await page.$eval('#detail .skill-list', (e) => e.textContent), /^鬼手（已使用）每局一次.*他人情報區。機密任務/);
    assert.equal(await page.$$eval('#detail [data-skill-key]', els => els.length), 1);
    assert.match(await page.$eval('#detail .secret-mission', el => el.textContent), /面前紅、藍情報合計至少 5 張/);
    await page.click('#detailDialog [data-close]');
    await undoFromMenu(page);
    await page.waitForSelector('#actions [data-choice="skill/鬼手"]');
    assert.equal(await page.$('#self .skill-spent'), null);
    await page.setViewport(previous);
}

// Each skill with a limit shows what is left of it on the seat, and in full in the agent file.
async function checkV124SkillUses(page) {
    const heroes = await page.evaluate(() => {
        const D = FengshengData, version = 124, numbers = D.skillNumbersForVersion(version);
        const key = name => name === '速譯' ? '速譯抽牌' : name;
        return Object.values(D.heroesForVersion(version)).map(({ name, skills }) => ({
            name, limited: skills.filter(skill => Number.isFinite(numbers[key(skill)]?.game)).map(skill => [skill, numbers[key(skill)].game])
        })).filter(hero => hero.limited.length);
    });
    assert.ok(heroes.length >= 8);
    const previous = page.viewport();
    for (const width of [1280, 320]) {
        await page.setViewport({ ...previous, width, height: width === 320 ? 568 : 800 });
        for (const { name, limited } of heroes) for (const left of [1, 0]) {
            await page.evaluate(({ name, limited, left }) => {
                const { roles, heroes } = FengshengData, others = Object.keys(heroes).filter(hero => hero !== name).slice(0, roles.length - 1);
                game.reset();
                game.seat = 0;
                const g = game.match = new Fengsheng.Match(roles.map((_, i) => ({ ai: i > 0, name: '玩家 ' + i })), 7,
                    124, { roles, heroes: [others[0], name, ...others.slice(1)], firstSeat: 0 });
                g.move(0, { hero: others[0] });
                const p = g.players[1];
                p.concealed = false;
                p.skillUses = Object.fromEntries(limited.map(([skill, count]) =>
                    [skill === '速譯' ? '速譯抽牌' : skill, { game: count - left, round: 0, roundNo: g.roundNo }]));
                if (name === '閃靈') p.sniperUsesLeft = left;
                game.clearPlayback();
                game.refresh(g.view(0), true);
            }, { name, limited, left });
            const seat = '#rivals [data-seat="1"]', badge = await page.$eval(seat + ' .energy-status', el => ({
                text: el.textContent, label: el.getAttribute('aria-label'), used: el.classList.contains('skill-spent'),
                box: [el, el.closest('.seat')].map(e => e.getBoundingClientRect()).map(r => [r.left, r.top, r.right, r.bottom].map(Math.round))
            }));
            assert.equal(badge.text, limited[0][0] + (left ? ' 剩 1' : ' 用完'), name);
            assert.equal(badge.used, !left, name);
            const [pill, whole] = badge.box;
            assert.ok(pill[2] > pill[0] && pill[0] >= whole[0] && pill[2] <= whole[2] + 1, name + ' ' + width + ' ' + JSON.stringify(badge.box));
            for (const [skill] of limited) assert.match(badge.label, new RegExp(skill + (left ? '(剩 1 次|還可抽 1 張)' : '已用完')), name);
        }
    }
    await page.setViewport(previous);
}

async function checkInterrogation(page) {
    const { back, camp, ally, rival } = await page.evaluate(() => {
        window.startSoloFixture(79);
        game.choose({ showAllFactions: false });
        game.choose({ hero: '六姐' });
        game.clearPlayback();
        const g = game.match;
        const six = g.players[0];
        const target = g.players.find(p => p.ai && p.role === six.role && p.hero !== '情報處長');
        const rival = g.players.find(p => p.role !== six.role && p.role !== '打醬油' && !['情報處長', '老鬼'].includes(p.hero));
        target.hand = [];
        rival.hand = [4, 5, 6, 10, 11];
        const back = g.cards.find(c => c.name === '退回').id;
        six.hand = [back, 0, 63, 64];
        g.pile = [3, 7, 8, 9];
        g.prompt.options = g.buildPlayOptions(six);
        game.refresh(g.view(six.i), true);
        return { back, camp: target.camp, ally: target.i, rival: rival.i };
    });
    assert.match(await page.$eval('#hand [data-card="63"] .fs-card-sub', el => el.textContent), /同陣營摸一張.*棄一張.*探底.*退回/);
    assert.match(await page.$eval('#hand [data-card="' + back + '"] .fs-card-sub', el => el.textContent), /探底.*試探/);
    await page.click('#hand [data-card="' + back + '"]');
    assert.ok(await page.$('#actions [data-choice="send/' + back + '"]'));
    const action = '#actions [data-choice="use/試探/' + back + '"]';
    assert.match(await page.$eval(action, el => el.textContent), /探底.*退回.*試探/);
    await page.click(action);
    assert.match(await page.$eval('#decision', el => el.textContent), /只有你會得知他的陣營/);
    await page.click('#rivals .seat.target[data-seat="' + ally + '"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.prompt.includes('拷問'));
    assert.equal(await page.evaluate(i => game.view.players[i].handCount, ally), 1);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), [0, 63, 64]);
    assert.match(await page.$eval('#decision', el => el.textContent), /拷問.*1 張手牌/);
    assert.equal(await page.$eval('#rivals [data-seat="' + ally + '"] .identity', el => el.textContent), '私查確認・' + camp);
    await page.click('#actions [data-choice="pass"]');
    await page.waitForFunction(() => !game.running && !game.items.length);
    await page.click('#hand [data-card="63"]');
    const probe = '#actions [data-choice="use/試探/63"]';
    assert.match(await page.$eval(probe, el => el.textContent), /使用【試探】/);
    await page.click(probe);
    await page.click('#rivals .seat.target[data-seat="' + rival + '"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.prompt.includes('拷問'));
    assert.match(await page.$eval('#decision', el => el.textContent), /拷問.*2 張手牌，再摸兩張牌/);
    assert.equal(await page.evaluate(i => game.view.players[i].handCount, rival), 4);
    await page.click('#actions [data-choice="yes"]');
    await page.waitForFunction(() => !game.running && !game.items.length);
    assert.equal(await page.evaluate(i => game.view.players[i].handCount, rival), 2);
    const hand = await page.evaluate(() => game.view.players[0].hand);
    assert.equal(hand.length, 6);
    assert.ok(hand.slice(2, 4).every(id => [4, 5, 6, 10, 11].includes(id)));
    assert.deepEqual(hand.slice(-2), [7, 3]);
    assert.equal(await page.$eval('#self .skill-spent', el => el.textContent), '拷問本回合已發動');
    await page.click('#inspectBtn');
    assert.match(await page.$eval('#detail .skill-list', el => el.textContent), /拷問（本回合已發動）/);
    await page.click('#detailDialog [data-close]');
    await page.click('#hand [data-card="64"]');
    await page.click('#actions [data-choice="use/試探/64"]');
    assert.deepEqual(await page.$$eval('#rivals .seat.target .seat-status', els => els.map(el => el.textContent)), Array(7).fill('已拷問，僅試探'));
    await page.click('#rivals .seat.target[data-seat="' + rival + '"]');
    await page.waitForFunction(i => !game.running && !game.items.length && game.view.players[i].handCount === 1, {}, rival);
    assert.doesNotMatch(await page.$eval('#decision', el => el.textContent), /拷問/);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), hand.filter(id => id !== 64));
}

async function checkMultiInterrogation(page) {
    await page.evaluate(() => {
        window.startSoloFixture(81, 98);
        game.choose({ showAllFactions: false });
        game.choose({ hero: '六姐' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
    });
    const ready = () => page.waitForFunction(() => !game.running && !game.items.length);
    assert.match(await page.$eval('#winRules', el => el.textContent), /兩名打醬油 BOT 同隊.*各 5 張/);
    await page.click('#inspectBtn');
    assert.equal(await page.$('#detail .secret-mission'), null);
    await page.click('#detailDialog [data-close]');
    const target = i => '#rivals .seat.target[data-seat="' + i + '"]';
    const status = i => page.$eval(target(i) + ' .seat-status', el => el.textContent);
    const select = async id => {
        await page.click('#hand [data-card="' + id + '"]');
        await page.click('#actions [data-choice="use/試探/' + id + '"]');
    };
    for (const [id, seat] of [[66, 2], [18, 3]]) {
        await select(id);
        assert.equal(await status(seat), '尚未拷問');
        if (seat === 3) assert.equal(await status(2), '已拷問，僅試探');
        await page.click(target(seat));
        await ready();
        assert.match(await page.$eval('#decision', el => el.textContent), /拷問/);
        await page.click('#actions [data-choice="yes"]');
        await ready();
        assert.equal(await page.$('#self .skill-spent'), null);
    }
    await select(19);
    assert.equal(await status(2), '已拷問，僅試探');
    assert.equal(await status(3), '已拷問，僅試探');
    assert.equal(await status(4), '尚未拷問');
    await page.click(target(2));
    await ready();
    assert.doesNotMatch(await page.$eval('#decision', el => el.textContent), /拷問/);
    assert.deepEqual(await page.evaluate(() => game.view.events.filter(e => e.skill === '拷問').map(e => e.target)), [2, 3]);
}

async function checkSearch(page) {
    const action = '#actions [data-choice="skill/搜取"]';
    await page.evaluate(() => {
        window.startSoloFixture(123, 5);
        game.choose({ hero: '六姐' });
        game.clearPlayback();
        const g = game.match;
        g.players[0].hand = [62, 0, 4];
        g.players[1].intel = [6, 7];
        g.pile = g.pile.filter(id => g.cards[id].color === '黑' && id !== 62 && id > 7);
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.refresh(g.view(0), true);
    });
    assert.equal(await page.$(action), null);
    const fast = await page.evaluate(() => game.fastForward);
    if (!fast) await page.click('#fastForwardBtn');
    await page.click('#hand [data-card="62"]');
    await page.click('#actions [data-choice="use/真偽莫辨/62"]');
    await page.waitForFunction(() => !game.running && !game.items.length && !game.view.players[1].alive);
    await checkViewport(page, [action]);
    await page.click(action);
    assert.match(await page.$eval('#decision', el => el.textContent), /搜取.*存活角色/);
    assert.equal(await page.$('#rivals .seat.target[data-seat="1"]'), null);
    assert.ok(await page.$('#actions [data-choice="cancel"]'));
    await page.click('#self .seat.target');
    assert.match(await page.$eval('#decision', el => el.textContent), /搜取.*手牌/);
    await page.click('#hand [data-card="0"]');
    await checkViewport(page, ['#actions [data-choice="0"]']);
    await page.click('#actions [data-choice="0"]');
    await page.waitForFunction(() => !game.running && game.view.players[0].intel.includes(0));
    assert.deepEqual(await page.evaluate(() => game.match.players[0].hand), [4]);
    assert.equal(await page.$(action), null);
    assert.match(await page.$eval('#self .skill-spent', el => el.textContent), /搜取已使用/);
    if (!fast) await page.click('#fastForwardBtn');
}

async function checkLove(page) {
    const { target, ordinary, marker } = await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '大美女' });
        game.clearPlayback();
        const g = game.match, beauty = g.players[0], target = g.players[1];
        const ordinary = g.pile.find(id => g.cards[id].color === '黑');
        g.pile.splice(g.pile.indexOf(ordinary), 1);
        const marker = FengshengData.roseMarkers[target.i][0];
        target.intel = [ordinary, marker];
        g.driver = g.runTurn(beauty);
        g.resume();
        game.refresh(g.view(beauty.i), true);
        return { target: target.i, ordinary, marker };
    });
    await page.click('#actions [data-choice="skill/愛情"]');
    await page.click('#rivals .seat.target[data-seat="' + target + '"]');
    const pick = '#actions [data-choice="' + marker + '"]';
    assert.match(await page.$eval(pick, el => el.textContent), /第 2 張黑情報【進階】（置入，共 2 張）/);
    await checkViewport(page, [pick, '#actions [data-choice="' + ordinary + '"]']);
    await page.click(pick);
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.players[0].usedLove);
    assert.deepEqual(await page.evaluate(i => game.view.players[i].intel, target), [ordinary]);
    const gift = '#actions [data-choice="skill/愛情/調度"]';
    assert.equal(await page.$('#actions [data-choice="skill/愛情"]'), null);
    assert.ok(await page.$(gift), 'burning leaves the gift for this turn');
    assert.equal(await page.$eval('#self .skill-uses', el => el.textContent), '愛情本回合還可給牌');
    await checkLoveGift(page, 123, 3);
    await checkLoveGift(page, 129, 4);
}

async function checkLoveGift(page, version, count) {
    const gift = '#actions [data-choice="skill/愛情/調度"]';
    const before = await page.evaluate((version, count) => {
        window.startSoloFixture(version);
        game.choose({ hero: '大美女' });
        game.clearPlayback();
        const g = game.match;
        g.players[1].hand.length = 1;
        g.players[2].hand.push(...g.pile.splice(g.players[2].hand.length - 8));
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.refresh(g.view(0), true);
        return { hand: g.players[0].hand.slice(), received: g.players[1].hand.slice(), draws: g.pile.slice(-count).reverse() };
    }, version, count);
    assert.equal(await page.$('#actions [data-choice="skill/愛情"]'), null);
    assert.equal(await page.$('#actions [data-choice="skill/愛情/摸牌"]'), null);
    const hand = i => '#hand [data-card="' + before.hand[i] + '"]';
    for (const cancel of [true, false]) {
        await page.click(gift);
        assert.match(await page.$eval('#decision', el => el.textContent), count === 4 ? /交給他四張手牌.*自己摸四張/ : /交給他三張手牌.*自己摸三張/);
        assert.equal(await page.$('#self .seat.target'), null);
        assert.ok(await page.$('#rivals .seat.target[data-seat="2"]'), 'eight cards still allow a gift');
        await page.click('#rivals .seat.target[data-seat="1"]');
        await page.click(hand(2));
        await page.click(hand(0));
        if (count === 4) await page.click(hand(3));
        assert.ok((await page.$eval('#decision', el => el.textContent)).includes('第 ' + count + '／' + count + ' 張手牌'));
        assert.equal(await page.$eval(hand(2), el => el.classList.contains('inactive')), true);
        await checkViewport(page, [hand(1), '#actions [data-choice="cancel"]']);
        if (cancel) {
            await page.click('#actions [data-choice="cancel"]');
            assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), before.hand);
        } else await page.click(hand(1));
    }
    await page.waitForFunction(() => !game.running && !game.items.length && (game.view.players[0].usedLoveGift || game.view.players[0].usedLove));
    if (version === 123) assert.equal(await page.$eval('#self .skill-uses', el => el.textContent), '愛情本回合還可燒黑');
    else assert.equal(await page.evaluate(() => game.view.players[0].usedLove), true);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), [...before.hand.slice(count), ...before.draws]);
    const indices = count === 4 ? [2, 0, 3, 1] : [2, 0, 1];
    assert.deepEqual(await page.evaluate(() => game.match.players[1].hand), [...before.received, ...indices.map(i => before.hand[i])]);
    assert.equal(await page.$(gift), null);
    await page.evaluate(() => game.openHistory());
    const row = await page.$$eval('.history-row', rows => rows.find(el => el.textContent.includes('發動【愛情】')).textContent);
    assert.match(row, count === 4 ? /將四張手牌交給.*自己摸四張牌/ : /將三張手牌交給.*自己摸三張牌/);
    assert.doesNotMatch(row, /黑情報|黑 \d|燒毀/);
    await page.click('#logDialog [data-close]');
}

async function checkRoundBurn(page) {
    const target = await page.evaluate(() => {
        game.reset();
        const seats = Array.from({ length: 8 }, (_, i) => ({ ai: i > 0, name: 'P' + i }));
        const g = new Fengsheng.Match(seats, 132, 48), ma = g.players[0];
        g.move(ma.i, { hero: '小馬哥' });
        game.match = g;
        game.seat = ma.i;
        const target = g.players.find(p => p.i && !['怪盜九九', '禮服蒙面人'].includes(p.hero));
        const blacks = g.pile.filter(id => g.cards[id].color === '黑').slice(0, 2);
        g.pile = g.pile.filter(id => !blacks.includes(id));
        g.driver = (function* () {
            for (const id of blacks) yield* g.receiveIntel(ma, id);
        })();
        g.resume();
        game.refresh(g.view(0), true);
        return target.i;
    });
    const seat = '#rivals .seat.target[data-seat="' + target + '"]';
    assert.match(await page.$eval('#decision', el => el.textContent), /發動後會自動燒毀/);
    await page.click(seat);
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.prompt.includes('本輪自動燒毀已用'));
    assert.match(await page.$eval('#decision', el => el.textContent), /這張黑情報會留在你面前/);
    assert.equal(await page.$eval('#self .skill-spent', el => el.textContent), '本輪自動燒毀已用');
    await page.click('#inspectBtn');
    assert.match(await page.$eval('#detail .skill-list', el => el.textContent), /英雄本色（本輪自動燒毀已用）/);
    await page.click('#detailDialog [data-close]');
    await page.click(seat);
    assert.deepEqual(await page.evaluate(i => [game.view.players[0].counts.黑, game.view.players[i].counts.黑], target), [1, 2]);
    await page.waitForFunction(() => !game.running && !game.items.length);
    await page.evaluate(() => game.openHistory());
    const rows = await page.$$eval('.history-row', els =>
        els.map(el => el.textContent).filter(text => text.includes('小馬哥【英雄本色】')));
    assert.equal(rows.length, 2);
    assert.match(rows[0], /第 1 輪 · 第 1 回合.*本輪已用過自動燒毀.*現有 1 張黑情報/);
    assert.match(rows[1], /第 1 輪 · 第 1 回合.*自動燒毀剛收到的.*小馬哥：黑 1 → 0/);
    await page.click('#logDialog [data-close]');
}

async function checkProtectedBurnReport(page) {
    const result = await page.evaluate(() => {
        const seats = Array.from({ length: 8 }, (_, i) => ({ ai: i > 0, name: 'P' + i }));
        const g = new Fengsheng.Match(seats, 53, 35);
        const lineup = ['職業殺手', '小馬哥', '大美女', '致命香水', '譯電員', '老鬼', '老槍', '怪盜九九'];
        g.players.forEach((p, i) => g.assignHero(p, lineup[i]));
        const [killer, receiver, beauty, perfume] = g.players;
        const marker = FengshengData.killMarkers[perfume.i][0];
        g.openFreshDeck();
        const takeCard = test => {
            const index = g.pile.findIndex(id => test(g.cards[id]));
            if (index < 0) throw Error('牌庫缺少情境指定的牌');
            return g.pile.splice(index, 1)[0];
        };
        const black = takeCard(c => c.name === '調包' && c.color === '黑');
        const red = takeCard(c => c.name === '調包' && c.color === '紅');
        const text = takeCard(c => c.name === '退回' && c.delivery === '文本' && c.color === '黑');
        const burn = takeCard(c => c.name === '燒毀');
        g.phase = '佈局';
        killer.hand = [text];
        beauty.hand = [red];
        perfume.hand = [burn];
        const choose = (p, key) => { if (!g.move(p.i, { key })) throw Error(key); };
        const placeKill = () => {
            g.turn = killer.i;
            g.driver = g.placeBlackIntel(killer, '擊殺');
            g.resume();
            choose(killer, String(perfume.i));
        };
        placeKill();
        g.driver = g.receiveIntel(perfume, black);
        g.resume();
        const receive = g.events.at(-1).id;
        g.turn = beauty.i;
        g.driver = g.playLove(beauty);
        g.resume();
        choose(beauty, String(perfume.i));
        choose(beauty, String(marker));
        const love = g.events.at(-1).id;
        const afterLove = perfume.intel.slice();
        placeKill();
        const secondKill = g.events.at(-1).id;
        g.driver = g.transmitIntel(killer, text);
        g.resume();
        choose(receiver, 'accept');
        choose(beauty, 'swap/' + red);
        const choices = g.prompt.options.filter(o => o.key.startsWith('burn/') && o.target === perfume.i);
        choose(perfume, 'burn/' + burn + '/' + perfume.i + '/' + black);
        const normalBurn = g.events.findLast(e => e.kind === 'burn').id;
        game.reset();
        game.match = g;
        game.seat = killer.i;
        game.refresh(g.view(killer.i), true);
        game.refresh(game.view, true);
        const badge = () => document.querySelector('.seat[data-seat="' + perfume.i + '"] .kill-count')?.textContent;
        const currentBadge = badge();
        game.running = true;
        game.presentedId = love;
        game.renderSeats();
        const badgeAfterLove = badge();
        game.running = false;
        game.refresh(g.view(killer.i), true);
        game.openHistory();
        const line = id => document.querySelector('.history-row[data-event-id="' + id + '"]').textContent;
        return {
            black, red, marker, afterLove, kept: perfume.intel, received: receiver.intel,
            targets: choices.map(o => o.blackId), choice: choices[0].label, currentBadge, badgeAfterLove,
            receive: line(receive), love: line(love), secondKill: line(secondKill), normalBurn: line(normalBurn)
        };
    });
    assert.deepEqual(result.targets, [result.black]);
    assert.match(result.choice, /第 1 張黑情報【調包】（(?:文本|直達|密電)，共 2 張）/);
    assert.deepEqual(result.afterLove, [result.black]);
    assert.deepEqual(result.kept, [result.marker]);
    assert.deepEqual(result.received, [result.red]);
    assert.equal(result.currentBadge, '其中擊殺 1');
    assert.equal(result.badgeAfterLove, undefined);
    assert.match(result.receive, /收下黑情報（假情報）【調包】。致命香水：黑 1 → 2，其中【擊殺】1 → 1。$/);
    assert.match(result.love, /【愛情】.*【擊殺】.*致命香水：黑 2 → 1，其中【擊殺】1 → 0。$/);
    assert.match(result.secondKill, /收下黑情報（假情報）【擊殺】。致命香水：黑 1 → 2，其中【擊殺】0 → 1。$/);
    assert.match(result.normalBurn, /【燒毀】移除黑情報【調包】。致命香水：黑 2 → 1，其中【擊殺】1 → 1。$/);
    await page.click('#logDialog [data-close]');
    const viewport = page.viewport();
    for (const [width, height] of [[320, 568], [390, 844], [1746, 814]]) {
        await page.setViewport({ ...viewport, width, height });
        await checkViewport(page, ['.seat[data-seat="3"] .kill-count']);
    }
    await page.setViewport(viewport);
}

async function checkTurnBurnReport(page, version) {
    const result = await page.evaluate(version => {
        game.reset();
        const seats = Array.from({ length: 8 }, (_, i) => ({ ai: i > 0, name: 'P' + i }));
        const g = new Fengsheng.Match(seats, 132, version);
        g.move(0, { hero: '禮服蒙面人' });
        const [owner, sender] = g.players;
        g.openFreshDeck();
        const [ordinary, printed] = g.pile.filter(id => g.cards[id].color === '黑');
        g.pile = g.pile.filter(id => id !== ordinary && id !== printed);
        owner.intel = [ordinary];
        const protectedId = g.cards[printed].roseId;
        g.driver = g.receiveIntel(owner, protectedId, sender);
        g.resume();
        const receipt = g.events.at(-1).id;
        g.driver = g.runTurn(owner);
        g.resume();
        const burn = g.events.findLast(e => e.kind === 'burn').id;
        game.seat = 0;
        game.match = g;
        game.refresh(g.view(0), true);
        const badge = document.querySelector('#self .kill-count').textContent;
        const progress = document.querySelector('#self .stealth-pill').textContent;
        game.openHistory();
        const row = id => document.querySelector('.history-row[data-event-id="' + id + '"]').textContent;
        return { badge, progress, receipt: row(receipt), burn: row(burn) };
    }, version);
    assert.equal(result.badge, '其中血染玫瑰 1');
    assert.match(result.receipt, /黑 1 → 2，其中【血染玫瑰】0 → 1/);
    assert.match(result.burn, /回合開始.*【英雄】自動燒毀.*黑 2 → 1，其中【血染玫瑰】1 → 1/);
    await page.click('#logDialog [data-close]');
    if (version >= 53) {
        assert.equal(result.progress, '玫瑰黑 1/2');
        await page.evaluate(() => {
            const g = game.match;
            g.driver = g.runTurn(g.players[0]);
            g.resume();
            game.refresh(g.view(0), true);
        });
        assert.equal(await page.$('#self .kill-count'), null);
        assert.doesNotMatch(await page.$eval('#self .stealth-pill', el => el.textContent), /玫瑰黑/);
    } else assert.doesNotMatch(result.progress, /玫瑰黑/);
}

async function checkAutomaticTranslation(page) {
    const { intel, single } = await page.evaluate(() => {
        window.startSoloFixture();
        game.choose({ hero: '譯電員' });
        game.clearPlayback();
        const g = game.match, reader = g.players[0];
        const sender = g.players.find(p => p.ai && !['刀鋒', '怪盜九九'].includes(p.hero));
        const direct = g.cards.find(c => c.name === '直達情報' && c.color === '藍').id;
        for (const p of g.players) p.hand = [];
        reader.hand = [0, 1, 2, 6, 7, 8, 9];
        sender.hand = [direct];
        const source = g.players.find(p => p !== reader && p !== sender);
        source.hand = [12, 13];
        const single = g.players.find(p => ![reader, sender, source].includes(p));
        single.hand = [14];
        g.pile = [11, 10];
        g.driver = g.transmitIntel(sender, direct, reader.i);
        g.resume();
        game.refresh(g.view(0), true);
        return { intel: direct, single: single.i };
    });
    assert.equal(await page.$('#actions [data-choice="suyi"]'), null);
    assert.match(await page.$eval('#decision', el => el.textContent), /速譯.*選一名其他存活角色/);
    await page.click('#rivals .seat.target[data-seat="' + single + '"]');
    await page.waitForSelector('#actions [data-choice="accept"]');
    assert.ok(await page.$('#actions [data-choice="accept"]'));
    assert.deepEqual(await page.evaluate(() => [game.view.transit.cardId, game.view.players[0].hand.length]), [intel, 8]);
    assert.deepEqual(await page.evaluate(i => [game.match.players[0].hand.at(-1), game.match.players[i].hand, game.match.pile], single), [14, [], [11, 10]]);
    assert.match(await page.$eval('#transitPanel', el => el.innerText), /藍情報/);
    assert.ok(await page.evaluate(id => game.view.events.some(e => e.skill === '速譯' && e.card === id &&
        e.text.includes('僅你可見')), intel));
}

async function checkTranslationTransfer(page) {
    await page.evaluate(() => {
        // The reader starts, with no mourner to act before the transfer.
        window.startSoloFixture(123, 5);
        game.choose({ hero: '譯電員' });
        game.clearPlayback();
        const g = game.match, [reader, heir] = g.players;
        g.driver = g.handleDeath(reader, heir, { directKill: true });
        g.resume();
        game.refresh(g.view(0), true);
    });
    assert.match(await page.$eval('#decision', el => el.textContent), /傳譯.*速譯.*存活角色.*不能抽取手牌/);
    assert.ok(await page.$('#actions [data-choice="pass"]'));
    assert.equal(await page.$$('.seat.target').then(els => els.length), 7);
    await page.click('#rivals .seat.target[data-seat="1"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.players[1].skills.includes('速譯'));
    await page.evaluate(() => game.detail(1));
    const detail = await page.$eval('#detail .skill-list', el => el.textContent);
    assert.match(detail, /速譯（傳譯）.*私下查看.*改為拒收.*不能抽取手牌/);
    assert.doesNotMatch(detail, /每回合前兩次查看/);
    await page.click('#detailDialog [data-close]');
}

async function checkReconsiderSwap(page) {
    for (const key of ['accept', 'reject']) {
        const { sender, swap } = await page.evaluate(() => {
            window.startSoloFixture();
            game.choose({ hero: '譯電員' });
            game.clearPlayback();
            const g = game.match;
            const [sender, other, source] = g.players.filter(p => p.ai && !['刀鋒', '怪盜九九', '老金', '致命香水'].includes(p.hero));
            const direct = g.cards.find(c => c.name === '直達情報' && c.color === '藍').id;
            const swap = g.cards.find(c => c.name === '調包' && c.color === '黑').id;
            for (const p of g.players) p.hand = [];
            g.turn = sender.i;
            sender.hand = [direct];
            other.hand = [swap];
            source.hand = [0, 1];
            g.driver = g.transmitIntel(sender, direct, 0);
            g.resume();
            if (!g.move(0, { key: String(source.i) })) throw Error('未能抽取第一張手牌');
            if (!g.move(0, { key: 'accept' }) || !g.move(other.i, { key: 'swap/' + swap })) throw Error('未能調包');
            game.refresh(g.view(0), true);
            return { sender: sender.i, swap };
        });
        assert.match(await page.$eval('#decision', el => el.textContent), /【速譯】.*【調包】換入黑情報.*還要收下嗎/);
        assert.deepEqual(await page.evaluate(() => game.view.players[0].hand.slice().sort()), [0, 1]);
        assert.match(await page.$eval('#transitPanel', el => el.innerText), /黑情報/);
        assert.match(await page.$eval('#actions [data-choice="accept"]', el => el.textContent), /仍收下/);
        assert.match(await page.$eval('#actions [data-choice="reject"]', el => el.textContent), /改為拒收.*發報者/);
        await page.click('#actions [data-choice="' + key + '"]');
        await page.waitForFunction(() => !game.running && !game.items.length);
        const to = key === 'reject' ? sender : 0;
        assert.deepEqual(await page.evaluate(i => game.view.players[i].intel, to), [swap]);
    }
}

async function checkRoseUses(page) {
    await page.evaluate(() => {
        window.startSoloFixture(99, 464);
        game.choose({ hero: '黑玫瑰' });
        game.clearPlayback();
        game.match.pile = [12, 11, 3, 2];
        game.refresh(game.match.view(0), true);
    });
    assert.match(await page.$eval('#decision', el => el.textContent), /血染玫瑰.*黑情報（進階）.*不消耗手牌.*不額外摸牌/);
    assert.ok(await page.$('#actions [data-choice="pass"]'));
    assert.ok(await page.$('#self .seat.target'));
    await page.click('.seat.target[data-seat="1"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.phase === '佈局');
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), [33, 73, 47, 2, 3]);
    assert.equal(await page.evaluate(() => game.match.cards[game.view.players[1].intel[0]].marker), true);
    assert.match(await page.$eval('#self .skill-spent', el => el.textContent), /血染玫瑰本回合已用/);
    await page.evaluate(() => game.undo());
    assert.ok(await page.$('.seat.target[data-seat="1"]'));
    assert.deepEqual(await page.evaluate(() => game.view.players[1].intel), []);

    await checkRoseFromHand(page, 98, 464, [33, 73, 47]);
    await checkRoseFromHand(page, 127, 1883, [16, 10, 2]);

    // 精明 draws the first black after the placement window has closed.
    await page.evaluate(() => {
        window.startSoloFixture(undefined, 371);
        game.choose({ hero: '黑玫瑰' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
    });
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), [218, 2, 0, 71, 259, 7]);
    assert.equal(await page.evaluate(() => game.view.phase), '佈局');
    assert.equal(await page.$('#actions [data-choice="skill/血染玫瑰"]'), null);
    await page.click('#hand [data-card="71"]');
    assert.ok(await page.$('#actions [data-choice="use/試探/71"]'));
    assert.equal(await page.$('.seat.target'), null);
}

async function checkRoseFromHand(page, version, seed, [first, second, red]) {
    await page.evaluate((version, seed) => {
        window.startSoloFixture(version, seed);
        game.choose({ hero: '黑玫瑰' });
        game.clearPlayback();
        const g = game.match;
        g.pile = [12, 11, 3, 0];
        game.refresh(g.view(0), true);
    }, version, seed);
    const prompt = await page.$eval('#decision', el => el.textContent);
    assert.match(prompt, /血染玫瑰.*黑色手牌.*黑情報（進階）.*每回合限一次/);
    assert.equal(prompt.includes('再摸一張牌'), version === 98);
    assert.ok(await page.$('#hand .inactive[data-card="' + red + '"]'));
    assert.ok(await page.$('#actions [data-choice="pass"]'));
    assert.equal(await page.$('.seat.target'), null);
    await page.click('#hand [data-card="' + first + '"]');
    assert.ok(await page.$('#self .seat.target'));
    await page.click('#actions [data-clear]');
    assert.equal(await page.$('.seat.target'), null);
    await page.click('#hand [data-card="' + second + '"]');
    await page.click('.seat.target[data-seat="1"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.phase === '佈局');
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), [first, red, 0, 3, 11]);
    assert.deepEqual(await page.evaluate(() => {
        const card = game.match.cards[game.view.players[1].intel[0]];
        return [card.name, card.advanced, card.printedId];
    }), ['黑情報（進階）', '進階', second]);
    assert.equal(await page.$eval('#rivals .seat[data-seat="1"] .kill-count', el => el.textContent), '其中進階 1');
    assert.match(await page.$eval('#self .skill-spent', el => el.textContent), /血染玫瑰本回合已用/);
    await page.click('#inspectBtn');
    assert.match(await page.$eval('#detail .skill-list', el => el.textContent), /血染玫瑰（本回合已用）/);
    await page.click('#detailDialog [data-close]');
}

async function checkRoseEnergy(page) {
    const badge = () => page.$eval('#self .skill-uses, #self .skill-spent', el => el.textContent);
    const { target, marker } = await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '黑玫瑰' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        return { target: 1, marker: FengshengData.roseMarkers[1][0] };
    });
    // The first turn only has its own point, so play goes straight to the layout phase.
    assert.equal(await page.evaluate(() => game.view.phase), '佈局');
    assert.equal(await badge(), '能量 1/8');
    // Small seats show the bare count beside the camp or the name, without growing the seat.
    const viewport = page.viewport();
    for (const [width, height] of [[320, 568], [390, 664], [568, 320]]) {
        await page.setViewport({ ...viewport, width, height });
        await checkViewport(page, ['#self .seat']);
        assert.deepEqual(await page.evaluate(() => {
            const seat = document.querySelector('#self .seat'), el = seat.querySelector('.energy-status');
            const box = seat.getBoundingClientRect(), r = el.getBoundingClientRect(), height = box.height;
            const inside = r.width > 0 && r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom;
            el.style.display = 'none';
            const grows = height > seat.getBoundingClientRect().height + 1;
            el.style.display = '';
            return { text: el.innerText, inside, grows };
        }), { text: '1/8', inside: true, grows: false }, width + '×' + height);
    }
    await page.setViewport(viewport);
    await page.evaluate(() => {
        const g = game.match;
        g.players[0].roseEnergy = 8;
        g.driver = g.runTurn(g.players[0]);
        g.resume();
        game.refresh(g.view(0), true);
    });
    assert.equal(await badge(), '能量 9/8');
    assert.match(await page.$eval('#decision', el => el.textContent), /血染玫瑰.*消耗 8 點能量，目前 9 點/);
    assert.ok(await page.$('#actions [data-choice="pass"]'));
    assert.ok(await page.$('#self .seat.target'));
    await page.click('.seat.target[data-seat="' + target + '"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.players[0].roseEnergy === 1);
    assert.deepEqual(await page.evaluate(i => game.view.players[i].intel, target), [marker]);
    assert.equal(await badge(), '能量 1/8');
    await page.click('#inspectBtn');
    assert.match(await page.$eval('#detail .skill-list', el => el.textContent), /血染玫瑰（能量 1\/8，本回合已用）/);
    await page.click('#detailDialog [data-close]');
    await page.evaluate(() => game.openHistory());
    assert.ok(await page.$$eval('.history-row', rows => rows.some(el => /血染玫瑰.*能量剩 1 點/.test(el.textContent))));
    await page.click('#logDialog [data-close]');
}

async function checkThiefPair(page, version) {
    await page.evaluate(version => {
        window.startSoloFixture(version, 464);
        game.choose({ hero: '怪盜九九' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        game.choose({ key: 'send/2' });
        game.choose({ key: '1' });
    }, version);
    await page.waitForFunction(() => !game.running && game.view.prompt?.startsWith('【陰謀】'));
    const first = '.seat.target[data-seat="1"]', second = '.seat.target[data-seat="2"]';
    const one = '#actions [data-choice="one"]', cancel = '#actions [data-choice="cancel"]';
    const before = await page.evaluate(() => game.view.players.map(p => p.handCount));
    const firstHero = await page.evaluate(() => game.view.players[1].hero);
    assert.ok(await page.$('#actions [data-choice="pass"]'));
    await page.click(first);
    if (version >= 103) {
        await checkViewport(page, [first, second, one, cancel]);
        assert.match(await page.$eval(first, el => el.textContent), /再抽 1 張/);
    } else {
        assert.equal(await page.$(first), null);
        assert.equal(await page.$(one), null);
    }
    const next = version >= 103 ? '第二張要抽誰？' : '請選第二人。';
    assert.equal(await page.$eval('#decision', el => el.textContent), '【陰謀】已選' + firstHero + '，' + next);
    assert.deepEqual(await page.evaluate(() => game.view.players.map(p => p.handCount)), before);
    await page.click(cancel);
    for (const pick of version >= 103 ? [first, one, second] : [second]) {
        await page.click(first);
        await page.click(pick);
        await page.waitForFunction(() => game.match.events.some(e => e.skill === '陰謀'));
        const event = await page.evaluate(() => game.match.events.find(e => e.skill === '陰謀'));
        assert.deepEqual(event.targets, pick === second ? [1, 2] : [1]);
        if (pick !== second) assert.ok(event.text.includes(pick === first ? '2 張手牌' : '1 張手牌'));
        await page.evaluate(() => game.undo());
        assert.ok(await page.$(first));
        assert.deepEqual(await page.evaluate(() => game.view.players.map(p => p.handCount)), before);
    }
}

async function checkDirectKill(page) {
    await page.evaluate(() => {
        window.startSoloFixture(116, 464);
        game.choose({ hero: '職業殺手' });
        game.clearPlayback();
        const g = game.match;
        if (g.phase !== '佈局') throw Error('Unexpected turn-start 擊殺 prompt');
        for (const p of g.players) if (p.sniperUsesLeft) p.sniperUsesLeft = 0;
        const recipient = g.players.find(p => ['老槍', '六姐', '刀鋒', '老金', '貝雷帽', '黑玫瑰', '情報處長', '致命香水'].includes(p.hero));
        g.driver = g.receiveIntel(recipient, 6);
        g.resume();
        game.refresh(g.view(0), true);
    });
    const follow = '#actions [data-choice="skill/擊殺"]';
    await checkViewport(page, [follow, '#actions [data-choice="pass"]']);
    assert.match(await page.$eval(follow, el => el.textContent), /追加一張黑情報.*黑 1 → 2/);
    const preview = await page.evaluate(() => {
        const option = game.view.options.find(o => o.skill === '擊殺');
        return game.intelDetails(option.preview, option).textContent;
    });
    assert.match(preview, /追加對象.*追加後的張數/);
    assert.doesNotMatch(preview, /收件|收下/);
    await page.click(follow);
    await page.waitForFunction(() => game.view.players.some(p => p.counts.黑 === 2));
    assert.ok(await page.evaluate(() => game.view.players.every(p => p.alive) && !game.view.players[0].usedOnce.擊殺));

    // Replays before v116 still offer the original direct kill.
    await page.evaluate(() => {
        window.startSoloFixture(98, 57);
        game.choose({ hero: '職業殺手' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
    });
    assert.match(await page.$eval('#decision', el => el.textContent), /【擊殺】每局限一次.*直接陣亡/);
    assert.equal(await page.$eval('#actions [data-choice="pass"]', el => el.textContent), '保留【擊殺】');
    const target = '.seat.target[data-seat="2"]';
    assert.match(await page.$eval(target, el => el.textContent), /小馬哥.*直接陣亡/);
    await page.click(target);
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.phase === '佈局');
    assert.deepEqual(await page.evaluate(() => {
        const [, , ma, flash] = game.view.players;
        return [ma.alive, ma.intel, flash.sniperUsesLeft];
    }), [false, [], 2]);
    assert.match(await page.$eval('#self .skill-spent', el => el.textContent), /擊殺已使用/);
    await page.evaluate(() => game.undo());
    assert.ok(await page.$(target));
    assert.equal(await page.evaluate(() => game.view.players[0].usedOnce.擊殺), undefined);
}

async function checkSniperUses(page) {
    const cards = await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '閃靈' });
        game.clearPlayback();
        const g = game.match;
        const ids = [1, 0].map((seat) => {
            const id = g.pile.pop();
            g.players[seat].intel.push(id);
            return id;
        });
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.refresh(g.view(0), true);
        return ids;
    });
    const action = '#actions [data-choice="skill/狙擊"]';
    let incoming;
    for (const [index, seat] of [1, 0].entries()) {
        if (index === 1) {
            await page.waitForFunction(() => !game.running && !game.items.length);
            incoming = await page.evaluate(() => {
                const g = game.match;
                const [id] = g.pile.splice(g.pile.findIndex(card => g.cards[card].color === '紅'), 1);
                g.turn = 1;
                g.driver = g.receiveIntel(g.players[2], id, g.players[1]);
                g.resume();
                game.refresh(g.view(0), true);
                return id;
            });
            assert.match(await page.$eval('#decision', el => el.textContent), /收下了.*判定勝負或陣亡前/);
        }
        await page.waitForSelector(action, { visible: true });
        const remaining = '剩 ' + (2 - index) + ' 次';
        assert.ok((await page.$eval(action, (el) => el.textContent)).includes(remaining));
        assert.equal(await page.$eval('#self .skill-uses', (el) => el.textContent), '狙擊' + remaining);
        await page.click(action);
        await page.click('.seat.target[data-seat="' + seat + '"]');
        await page.click('#actions [data-choice="' + cards[index] + '"]');
    }
    await page.waitForFunction(() => !game.running && !game.items.length);
    assert.deepEqual(await page.evaluate(() => game.match.players.slice(0, 3).map((p) => p.intel)), [[], [], [incoming]]);
    assert.equal(await page.$(action), null);
    assert.equal(await page.$eval('#self .skill-spent', (el) => el.textContent), '狙擊已使用');
    await page.click('#inspectBtn');
    assert.match(await page.$eval('#detail .skill-list', (el) => el.textContent), /狙擊（已使用）.*每局兩次/);
    await page.click('#detailDialog [data-close]');
}

async function checkProtectedSniper(page) {
    const viewport = page.viewport();
    for (const source of ['擊殺', '血染玫瑰']) {
        const landscape = source === '血染玫瑰';
        await page.setViewport({ ...viewport, width: landscape ? 568 : 320, height: landscape ? 320 : 568 });
        const id = await page.evaluate(source => {
            window.startSoloFixture(source === '擊殺' ? 115 : 123);
            game.choose({ hero: '閃靈' });
            game.clearPlayback();
            const g = game.match, [flash, owner] = g.players;
            const id = (source === '擊殺' ? FengshengData.killMarkers : FengshengData.roseMarkers)[owner.i][0];
            owner.intel = source === '擊殺' ? [id] : [id, 6];
            g.prompt.options = g.buildPlayOptions(flash);
            game.refresh(g.view(0), true);
            return id;
        }, source);
        const action = '#actions [data-choice="skill/狙擊"]';
        const target = '.seat.target[data-seat="1"]';
        await page.click(action);
        assert.match(await page.$eval(target, el => el.textContent), source === '擊殺' ? /消耗 2 次/ : /消耗 1 或 2 次/);
        await page.click(target);
        const card = '#actions [data-choice="' + id + '"]';
        await checkViewport(page, [card, '#actions [data-choice="cancel"]']);
        assert.equal(await page.$eval(card, el => el.textContent), '燒毀【黑情報（進階）】（消耗 2 次）');
        if (source === '血染玫瑰') assert.match(await page.$eval('#actions [data-choice="6"]', el => el.textContent), /消耗 1 次/);
        await page.click('#actions [data-choice="cancel"]');
        assert.equal(await page.evaluate(() => game.view.players[0].sniperUsesLeft), 2);
        await page.evaluate(id => {
            const g = game.match, [, owner, sender] = g.players;
            owner.intel = [6, 7];
            g.turn = sender.i;
            g.driver = g.receiveIntel(owner, id, sender);
            g.resume();
            game.refresh(g.view(0), true);
        }, id);
        assert.match(await page.$eval('#decision', el => el.textContent), /收下了黑情報（進階）。.*發動【狙擊】/);
        await checkViewport(page, [action, '#actions [data-choice="pass"]']);
        await page.click(action);
        await page.click(target);
        assert.match(await page.$eval(card, el => el.textContent), /消耗 2 次.*剛收下/);
        await revealPage(page, card);
        await page.click(card);
        await page.waitForFunction(() => !game.showingEvent && game.view.players[0].sniperUsesLeft === 0);
        assert.deepEqual(await page.evaluate(() => game.view.players[1].intel), [6, 7]);
        assert.equal(await page.$eval('#self .skill-spent', el => el.textContent), '狙擊已使用');
    }
    await page.setViewport(viewport);
}

async function checkHeroDraw(page) {
    const receive = version => page.evaluate(version => {
        window.startSoloFixture(version);
        game.choose({ hero: '禮服蒙面人' });
        game.clearPlayback();
        const g = game.match, [mask, ally] = g.players;
        for (const p of g.players) if (p.sniperUsesLeft) p.sniperUsesLeft = 0;
        mask.hand = [0, 1];
        ally.hand = [2, 3];
        g.driver = g.receiveIntel(mask, 6);
        g.resume();
        game.refresh(g.view(0), true);
    }, version);
    await receive(123);
    assert.match(await page.$eval('#decision', el => el.textContent), /英雄.*自己摸三張牌，並可指定.*其他存活角色摸六張.*只要自己摸就選自己/);
    assert.match(await page.$eval('#self .seat.target', el => el.textContent), /可摸 3 張/);
    assert.match(await page.$eval('#rivals .seat.target[data-seat="1"]', el => el.textContent), /可摸 6 張/);
    await page.click('#rivals .seat.target[data-seat="1"]');
    await page.waitForFunction(() => !game.showingEvent && !game.match.prompt);
    assert.deepEqual(await page.evaluate(() => game.view.players.slice(0, 2).map(p => p.handCount)), [5, 8]);
    for (const self of [false, true]) {
        await receive(140);
        assert.match(await page.$eval('#decision', el => el.textContent), /英雄.*選一人摸六張.*再摸三張.*選自己共摸九張/);
        assert.match(await page.$eval('#self .seat.target', el => el.textContent), /可摸 9 張/);
        assert.match(await page.$eval('#rivals .seat.target[data-seat="1"]', el => el.textContent), /可摸 6 張/);
        assert.ok(await page.$('#actions [data-choice="pass"]'));
        await page.click(self ? '#self .seat.target' : '#rivals .seat.target[data-seat="1"]');
        await page.waitForFunction(() => !game.showingEvent && !game.match.prompt);
        assert.deepEqual(await page.evaluate(() => game.view.players.slice(0, 2).map(p => p.handCount)), self ? [11, 2] : [5, 8]);
    }
    for (const skip of [false, true]) {
        await receive(145);
        assert.match(await page.$eval('#decision', el => el.textContent), /英雄.*指定另一人摸六張.*再摸三張/);
        assert.equal(await page.$('#self .seat.target'), null);
        assert.match(await page.$eval('#rivals .seat.target[data-seat="1"]', el => el.textContent), /可摸 6 張/);
        await page.click(skip ? '#actions [data-choice="pass"]' : '#rivals .seat.target[data-seat="1"]');
        await page.waitForFunction(() => !game.showingEvent && !game.match.prompt);
        assert.deepEqual(await page.evaluate(() => game.view.players.slice(0, 2).map(p => p.handCount)), skip ? [2, 2] : [5, 8]);
    }
}

async function checkLingeringScent(page) {
    const setup = (version = 97) => page.evaluate(version => {
        window.startSoloFixture(version, 1987);
        game.choose({ hero: '致命香水' });
        game.clearPlayback();
        const g = game.match, [perfume, one, two, killed] = g.players;
        for (const p of g.players) if (p.sniperUsesLeft) p.sniperUsesLeft = 0;
        perfume.intel = [6, 7];
        one.intel = [3];
        two.intel = [FengshengData.roseMarkers[2][0], 0];
        killed.alive = false;
        killed.intel = [4];
        g.driver = g.receiveIntel(perfume, 8, g.players[4]);
        g.resume();
        game.refresh(g.view(0), true);
        return two.intel[0];
    }, version);
    const finish = () => page.waitForFunction(() => !game.running && !game.items.length && !game.view.prompt);
    const rose = await setup(116);
    assert.match(await page.$eval('.seat.target[data-seat="2"]', e => e.textContent), /燒毀紅情報/);
    await page.click('#rivals .seat.target[data-seat="2"]');
    await finish();
    assert.deepEqual(await page.evaluate(() => game.view.players[2].intel), [rose]);
    const id = await setup();
    assert.equal(await page.evaluate(() => game.view.players[0].alive), false);
    assert.match(await page.$eval('#decision', e => e.textContent), /【餘香】你已陣亡.*存活角色/);
    assert.deepEqual(await page.$$eval('.seat.target', es => es.map(e => e.dataset.seat).sort()), ['1', '2']);
    assert.match(await page.$eval('.seat.target[data-seat="1"]', e => e.textContent), /燒毀藍情報/);
    assert.match(await page.$eval('.seat.target[data-seat="2"]', e => e.textContent), /選一張燒毀/);
    assert.equal(await page.$eval('#actions [data-choice="pass"]', e => e.textContent), '略過【餘香】');
    await page.click('#rivals .seat.target[data-seat="2"]');
    const advanced = '#actions [data-choice="' + id + '"]';
    await page.waitForSelector(advanced);
    assert.match(await page.$eval(advanced, e => e.textContent), /燒毀.*黑情報（進階）/);
    await page.click(advanced);
    await finish();
    assert.deepEqual(await page.evaluate(() => game.view.players[2].intel), [0]);
    await setup();
    await page.click('#rivals .seat.target[data-seat="1"]');
    await finish();
    assert.deepEqual(await page.evaluate(() => game.view.players[1].intel), []);
    await setup();
    await page.click('#actions [data-choice="pass"]');
    await finish();
    assert.equal(await page.evaluate(() => game.view.events.some(e => e.skill === '餘香')), false);
}

async function checkMourningRefill(page) {
    await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '禮服蒙面人' });
        game.clearPlayback();
        const g = game.match, [mask, victim] = g.players;
        // This fixture starts with a lethal hit. A drafted 閃靈 could rescue
        // the victim before 悼亡, as covered separately by checkProtectedSniper.
        for (const p of g.players) if (p.sniperUsesLeft) p.sniperUsesLeft = 0;
        mask.hand = [0, 1, 2];
        victim.intel = [6, 7];
        g.driver = g.receiveIntel(victim, 8, g.players[2]);
        g.resume();
        game.refresh(g.view(0), true);
    });
    assert.match(await page.$eval('#decision', el => el.textContent), /悼亡.*可選自己/);
    await page.click('#self .seat.target');
    await page.waitForFunction(() => !game.running && !game.items.length);
    assert.equal(await page.evaluate(() => game.view.players[0].handCount), 8);

    await page.evaluate(() => {
        window.startSoloFixture(123);
        game.choose({ hero: '禮服蒙面人' });
        game.clearPlayback();
        const g = game.match, [mask, heir, full] = g.players;
        for (const p of g.players) if (p.sniperUsesLeft) p.sniperUsesLeft = 0;
        mask.intel = [6, 7];
        heir.hand = [];
        full.hand = [0, 1, 2, 3, 4, 5, 9, 10];
        g.pile = [12, 13, 14, 15, 16, 17, 18, 19];
        g.driver = g.receiveIntel(mask, FengshengData.roseMarkers[0][0], full);
        g.resume();
        game.refresh(g.view(0), true);
    });
    assert.equal(await page.evaluate(() => game.view.players[0].alive), false);
    assert.match(await page.$eval('#decision', el => el.textContent), /悼亡.*已陣亡.*補至八張/);
    assert.equal(await page.$('#rivals .seat.target[data-seat="2"]'), null);
    await page.click('#rivals .seat.target[data-seat="1"]');
    await page.waitForFunction(() => !game.running && !game.items.length);
    const result = await page.evaluate(() => ({
        filled: game.view.players[1].handCount,
        target: game.view.events.findLast(e => e.kind === 'skill' && e.skill === '悼亡').target
    }));
    assert.deepEqual(result, { filled: 8, target: 1 });
}

async function checkLoyalty(page) {
    // Saved v101 turns retain the former active skill and its undo path.
    await page.evaluate(() => {
        window.startSoloFixture(101, 464);
        game.choose({ hero: '小馬哥' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
    });
    const skill = '#actions [data-choice="skill/義氣"]';
    const counts = () => page.evaluate(() => game.view.players.slice(0, 2).map(p => p.handCount));
    await page.click(skill);
    await checkViewport(page, ['#self .seat.target', '#rivals .seat.target[data-seat="1"]', '#actions [data-choice="cancel"]']);
    await page.click('#actions [data-choice="cancel"]');
    assert.deepEqual(await counts(), [5, 3]);
    for (const [selector, expected] of [['#self .seat.target', [7, 3]], ['#rivals .seat.target[data-seat="1"]', [5, 5]]]) {
        await page.click(skill);
        await page.click(selector);
        await page.waitForFunction(() => !game.running && game.view.players[0].usedTurnSkill === '義氣');
        assert.deepEqual(await counts(), expected);
        assert.equal(await page.$(skill), null);
        await page.evaluate(() => game.undo());
        await page.waitForSelector(skill);
        assert.deepEqual(await counts(), [5, 3]);
    }
}

async function checkZhenwei(page) {
    // In v122 the deal still triggers Ma's counter.
    const hands = await page.evaluate(() => {
        window.startSoloFixture(122, 668);
        game.choose({ hero: '怪盜九九' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        return game.view.players.map(p => p.handCount);
    });
    const use = '#actions [data-choice="use/真偽莫辨/62"]';
    await page.click('#hand [data-card="62"]');
    await checkViewport(page, [use, '#actions [data-choice="send/62"]']);
    assert.doesNotMatch(await page.$eval(use, el => el.textContent), /狙擊/);
    // Eight separate receipt animations can outlast the browser's default wait.
    const fast = await page.evaluate(() => game.fastForward);
    if (!fast) await page.click('#fastForwardBtn');
    await page.click(use);
    await page.waitForFunction(() => !game.running && game.view.prompt.includes('陽謀'));
    await page.click('#actions [data-choice="pass"]');
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.players.every(p => p.intel.length >= 1));
    if (!fast) await page.click('#fastForwardBtn');
    const result = await page.evaluate(() => ({
        hands: game.view.players.map(p => p.handCount),
        ma: game.view.players.find(p => p.hero === '小馬哥').i,
        skills: game.view.events.filter(e => e.kind === 'skill').map(e => e.skill),
        black: game.view.players.filter(p => game.cards[p.intel[0]].color === '黑').map(p => p.hero),
        announcement: game.view.events.find(e => e.as === '真偽莫辨').text
    }));
    assert.deepEqual(result.hands, hands.map((n, i) => i === 0 ? n - 1 : i === result.ma ? n + 2 : n));
    assert.deepEqual(result.skills, ['不屈', '英雄本色']);
    assert.deepEqual(result.black, ['怪盜九九', '小馬哥', '譯電員']);
    assert.match(result.announcement, /逆時針分配情報，每人一張/);
    assert.doesNotMatch(result.announcement, /狙擊/);
    await undoFromMenu(page);
    await page.waitForFunction(() => game.view.prompt.includes('陽謀'));
    await undoFromMenu(page);
    await page.waitForSelector('#hand [data-card="62"]');
    assert.ok(await page.evaluate(() => game.view.players.every(p => !p.intel.length)));
    assert.deepEqual(await page.evaluate(() => game.view.players.map(p => p.handCount)), hands);

    // In v133 Ma deals himself black. The other seven receipts should follow
    // without a counter prompt, and undo must restore his original hand.
    const before = await page.evaluate(() => {
        window.startSoloFixture(133, 1092);
        game.choose({ hero: '小馬哥' });
        game.clearPlayback();
        game.refresh(game.match.view(0), true);
        return game.view.players[0].hand;
    });
    if (!fast) await page.click('#fastForwardBtn');
    await page.click('#hand [data-card="62"]');
    await page.click(use);
    await page.waitForFunction(() => !game.running && !game.items.length && game.view.players.every(p => p.intel.length === 1));
    if (!fast) await page.click('#fastForwardBtn');
    const dealt = await page.evaluate(() => ({
        count: game.view.players[0].handCount,
        skills: game.view.events.filter(e => e.kind === 'skill').map(e => e.skill),
        receipt: game.view.events.find(e => e.kind === 'intel' && e.seat === 0).text,
        phase: game.view.phase
    }));
    assert.deepEqual(dealt.skills, ['不屈']);
    assert.equal(dealt.count, before.length - 1 + 2);
    assert.match(dealt.receipt, /真偽莫辨.*不能用【英雄本色】反擊/);
    assert.equal(dealt.phase, '佈局');
    await undoFromMenu(page);
    await page.waitForSelector('#hand [data-card="62"]');
    assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), before);

    // Both versions can counter their own deal. Only v138 draws before the choice.
    for (const [version, seed, draws] of [[136, 993, 0], [138, 171, 2]]) {
        const hand = await page.evaluate((version, seed) => {
            window.startSoloFixture(version, seed);
            game.choose({ hero: '小馬哥' });
            game.clearPlayback();
            game.refresh(game.match.view(0), true);
            return game.view.players[0].hand;
        }, version, seed);
        if (!fast) await page.click('#fastForwardBtn');
        await page.click('#hand [data-card="62"]');
        await page.click(use);
        await page.waitForFunction(() => !game.running && game.view.prompt.includes('英雄本色'));
        assert.ok(await page.$('#actions [data-choice="pass"]'));
        const afterDraw = await page.evaluate(() => game.view.players[0].hand);
        assert.deepEqual(afterDraw.slice(0, hand.length - 1), hand.filter(id => id !== 62));
        assert.equal(afterDraw.length, hand.length - 1 + draws);
        await page.click('#rivals .seat.target[data-seat="1"]');
        await page.waitForFunction(() => !game.running && game.view.players.every(p => p.intel.length));
        if (!fast) await page.click('#fastForwardBtn');
        assert.deepEqual(await page.evaluate(() => game.view.players[0].hand), afterDraw);
        assert.deepEqual(await page.evaluate(() => game.view.events.filter(e => e.kind === 'skill').map(e => e.skill)), draws ? ['不屈', '英雄本色'] : ['英雄本色']);
        assert.equal(await page.evaluate(() => game.view.players[1].intel.length), 2);
    }
}

async function checkJinRefill(page) {
    await page.evaluate(() => {
        // Neither interfering seat has 攻守兼備, which would draw before 棄卒保帥.
        window.startSoloFixture(123, 46);
        game.choose({ hero: '老金' });
        game.clearPlayback();
        const g = game.match, [jin, ally, other, full] = g.players;
        jin.hand = [3, 4, 5];
        ally.hand = [9];
        other.hand = [10, 11];
        full.hand = [12, 13, 14, 15, 16, 17, 18, 19];
        g.pile = Array.from({ length: 20 }, (_, i) => 59 - i);
        g.driver = g.afterInterference(ally, { sender: jin.i, holder: ally.i }, '截獲');
        g.resume();
        game.refresh(g.view(0), true);
    });
    const interfere = (seat, action) => page.evaluate((seat, action) => {
        const g = game.match;
        g.driver = g.afterInterference(g.players[seat], { sender: 0, holder: 1 }, action);
        g.resume();
        game.refresh(g.view(0), true);
    }, seat, action);
    const targets = () => page.$$eval('.seat.target', els => els.map(el => el.dataset.seat).sort());
    assert.match(await page.$eval('#decision', el => el.textContent), /棄卒保帥.*【截獲】。指定另一人摸六張，你再摸三張。每人每輪限指定一次。/);
    assert.equal(await page.$('#actions [data-choice^="discard/"]'), null);
    assert.deepEqual(await targets(), ['1', '2', '3', '4', '5', '6', '7']);
    assert.match(await page.$eval('#rivals .seat.target[data-seat="3"]', el => el.textContent), /可摸 6 張/);
    assert.equal(await page.$('#self .seat.target'), null);
    assert.match(await page.$eval('#rivals .seat.target[data-seat="1"]', el => el.textContent), /可摸 6 張/);
    assert.equal(await page.$eval('#actions [data-choice="pass"]', el => el.textContent), '不指定');
    await page.click('#rivals .seat.target[data-seat="1"]');
    await page.waitForFunction(() => !game.running && !game.items.length);
    const result = await page.evaluate(() => ({
        kept: game.match.players[0].hand, filled: game.match.players[1].hand.length,
        named: game.view.events.findLast(e => e.kind === 'skill' && e.skill === '棄卒保帥')
    }));
    assert.deepEqual(result.kept, [3, 4, 5, 46, 47, 48], 'Jin draws three after the other seat draws six');
    assert.equal(result.filled, 7);
    assert.equal(result.named.target, 1);
    assert.match(result.named.text, /^老金發動【棄卒保帥】，指定.*摸六張牌，自己再摸三張牌$/);
    assert.equal(await page.$eval('#self .skill-spent', el => el.textContent), '已指定 1 人');
    // A second interference on the same turn excludes Jin and the seat already named.
    await interfere(2, '調包');
    assert.match(await page.$eval('#decision', el => el.textContent), /棄卒保帥.*【調包】。指定另一人/);
    assert.deepEqual(await targets(), ['2', '3', '4', '5', '6', '7']);
    await page.click('#actions [data-choice="pass"]');
    await page.waitForFunction(() => !game.view.prompt);
    assert.deepEqual(await page.evaluate(() => game.view.players[0].refilledSeats), [1]);
    await interfere(1, '退回');
    assert.equal(await page.evaluate(() => game.match.players[0].hand.length), 6, 'no bonus on pass');
    await page.click('#rivals .seat.target[data-seat="2"]');
    await page.waitForFunction(() => !game.showingEvent && game.view.players[0].handCount === 9);
    assert.equal(await page.$eval('#self .skill-spent', el => el.textContent), '已指定 2 人');
    await page.click('#self .seat-title');
    const skill = '#detail [data-skill-key="棄卒保帥"]';
    assert.match(await page.$eval(skill, el => el.textContent), /^棄卒保帥（本輪已指定 2、3 號）自己回合發報受干擾，可讓另一人摸六張，自己再摸三張。每人每輪限指定一次。$/);
    await page.click(skill);
    await page.evaluate(() => game.detail(game.seat));
    assert.match(await page.$eval(skill, el => el.textContent), /每次受他人干擾時，可指定一名其他存活角色摸六張牌，然後自己摸三張牌。每人每輪限指定一次。略過時不摸牌。$/);
    await page.click('#detailDialog [data-close]');
    // Looking back shows the seats named at that point.
    assert.deepEqual(await page.evaluate(() => {
        const before = game.presentedId;
        game.presentedId = game.view.events.find(e => e.skill === '棄卒保帥' && e.target === 1).id;
        const named = game.seatAtEvent(game.view.players[0]).refilledSeats;
        game.presentedId = before;
        return named;
    }), [1]);
    await interfere(2, '截獲');
    assert.deepEqual(await targets(), ['3', '4', '5', '6', '7'], 'named seats stay out for the rest of this round');
    await page.click('#actions [data-choice="pass"]');
    await page.waitForFunction(() => !game.view.prompt);
    // Jin's next turn starts a new round for the skill.
    await page.evaluate(() => {
        const g = game.match;
        g.turnNo += 8;
        g.players[0].hand = [3];
        g.players[2].hand.pop();
        g.driver = g.afterInterference(g.players[2], { sender: 0, holder: 1 }, '截獲');
        g.resume();
        game.refresh(g.view(0), true);
    });
    assert.deepEqual(await targets(), ['1', '2', '3', '4', '5', '6', '7'], 'every other seat that can draw may be named again');
    assert.equal(await page.$('#self .skill-spent'), null);
    await page.click('#actions [data-choice="pass"]');
}

async function checkJinGift(page) {
    await page.evaluate(() => {
        const lineup = ['老金', '黑玫瑰', '貝雷帽', '大美女', '刀鋒', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 14);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const swap = g.cards.find((c) => c.name === '調包').id;
        g.players[0].hand = [0];
        g.players[2].hand = [swap];
        g.pile = [10, 9, 8, 7, 6, 5];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        for (const [seat, key] of [[0, 'send/0'], [0, '1'], [1, 'accept'], [2, 'swap/' + swap], [0, 'yes']]) {
            if (!g.move(seat, { key })) throw Error('未能進入棄卒保帥贈牌步驟');
        }
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
    });
    await page.click('#rivals .seat.target[data-seat="3"]');
    const select = async (id) => {
        await page.click('#hand [data-card="' + id + '"]');
        await page.click('#actions [data-choice="' + id + '"]');
    };
    await select(5);
    assert.equal(await page.$eval('#hand [data-card="5"] .fs-card-foot', (el) => el.textContent), '已選作贈牌');
    await page.click('#hand [data-card="5"]');
    assert.match(await page.$eval('#detailDialog[open]', (el) => el.textContent), /已選作贈牌/);
    await page.click('#detailDialog [data-close]');
    await select(8);
    assert.equal(await page.evaluate(() => game.view.players[3].handCount), 0);
    await select(6);
    assert.deepEqual(await page.evaluate(() => game.match.players[3].hand), [5, 8, 6]);
}

async function checkInterceptThenSwap(page) {
    const result = await page.evaluate(() => {
        const lineup = ['致命香水', '老金', '老槍', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 14);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        const id = (name, color) => g.cards.find((c) => c.name === name && c.color === color).id;
        const direct = id('直達情報', '藍'), lure = id('調虎離山', '紅');
        const take = id('截獲', '藍'), swap = id('調包', '黑');
        const ownTake = id('截獲', '紅'), ownSwap = id('調包', '紅');
        const read = id('破譯', '藍'), secondRead = id('破譯', '紅');
        g.players.forEach((p) => { p.hand = []; });
        g.players[0].hand = [direct, lure, ownTake, ownSwap];
        g.players[1].hand = [read, secondRead];
        g.players[2].hand = [take, swap];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        const move = (seat, key) => { if (!g.move(seat, { key })) throw Error('unexpected move ' + key); };
        const show = (seat) => {
            game.seat = seat;
            game.refresh(g.view(seat), true);
            clearTimeout(game.botTimer);
        };
        const trail = () => [...document.querySelectorAll('.intel-trail li')].map((el) => el.textContent);
        const text = (selector) => document.querySelector(selector).textContent;
        const foot = (card) => text('#hand [data-card="' + card + '"] .fs-card-foot');
        game.reset();
        game.match = g;
        move(0, 'send/' + direct);
        move(0, '1');
        show(1);
        const choices = [...document.querySelectorAll('#actions [data-choice^="poyi/"]')].map((el) => el.textContent);
        document.querySelector('#hand [data-card="' + read + '"]').click();
        const single = text('#actions [data-choice^="poyi/"]');
        const timing = text('#hand [data-card="' + read + '"] .fs-card-timing');
        move(1, 'poyi/' + read);
        move(1, 'accept');
        move(2, 'intercept/' + take);
        show(0);
        const before = trail();
        move(2, 'swap/' + swap);
        show(0);
        const spectator = trail();
        const hidden = !!document.querySelector('#transitPanel .cipher-back') && !document.querySelector('#transitPanel [data-field="count"]');
        const reason = [foot(ownTake), foot(ownSwap)];
        document.querySelector('#hand [data-card="' + ownSwap + '"]').click();
        const inspected = text('#detail p');
        document.getElementById('detailDialog').close();
        show(1);
        const reader = trail().at(-1);
        show(2);
        const swapper = trail().at(-1);
        game.openHistory();
        const history = [...document.querySelectorAll('.history-row')].map((el) => el.lastChild.textContent);
        document.getElementById('logDialog').close();
        move(0, 'lure/' + lure + '/2');
        show(0);
        const lureRow = () => game.view.events.findLast((e) => e.as === '調虎離山').id;
        const beforePass = lureRow();
        move(0, 'pass'); // Declining 攻守兼備 resumes the forced return in a separate update.
        move(0, 'pass'); // Keep the sender's remaining hand at the end of the turn.
        show(0);
        return { choices, single, timing, before, spectator, hidden, reason, inspected, reader, swapper, history,
            sameRow: beforePass === lureRow(), nextTurn: g.turnNo, nextTrail: trail() };
    });
    const action = '【破譯】私下看牌，再決定收下或拒收';
    assert.deepEqual(result.choices, ['用藍牌 · ' + action, '用紅牌 · ' + action]);
    assert.equal(result.single, action);
    assert.equal(result.timing, '暗牌到你面前，決定收下或拒收前');
    assert.deepEqual(result.before, ['老槍【截獲】 老金 → 老槍']);
    assert.deepEqual(result.spectator, [...result.before, '老槍【調包】 藍情報 → 顏色未知']);
    assert.ok(result.hidden);
    assert.equal(result.reader, result.spectator[1]);
    assert.equal(result.swapper, '你（老槍）【調包】 藍情報 → 黑情報');
    assert.deepEqual(result.reason, ['不能截獲自己發出的情報', '這份情報已被調包過']);
    assert.equal(result.inspected, result.reason[1]);
    assert.deepEqual(result.history.filter((s) => /截獲|破譯|已看過牌面/.test(s)),
        ['老槍打出【截獲】，收件人從老金改為老槍', '老金用【破譯】私下查看這張情報，再決定收下或拒收']);
    assert.ok(result.history.every((s) => !/當前情報 ·|顏色未公開|訊息未知/.test(s)));
    assert.ok(result.sameRow);
    assert.equal(result.nextTurn, 2);
    assert.deepEqual(result.nextTrail, []);
}

async function checkDurations(page, majorSeconds) {
    for (const [ms, kinds] of [
        [500, ['turn', 'draw', 'MustAccept', 'acceptIntent', 'deal', 'shuffle', 'receiptResult']],
        [2000, ['reject', 'probe', 'lure', 'lock', 'decrypt', 'intercept', 'zhenwei', 'counterResult', 'cardMiss', 'redirect']],
        [majorSeconds * 1000, ['card', 'skill', 'reveal', 'conceal', 'transmit', 'intel', 'response', 'swap', 'burn', 'death', 'victory']]
    ]) {
        const durations = await page.evaluate((kinds) => kinds.map((kind) => game.eventDurationMs(kind)), kinds);
        assert.deepEqual(durations, kinds.map(() => majorSeconds ? ms : 0));
    }
}

async function checkFastForward(page) {
    // Interrupt an actual skill animation and its five-second timer with more reports queued.
    const active = await page.evaluate(() => {
        window.startSoloFixture(Fengsheng.currentRulesVersion);
        const g = game.match;
        g.move(0, { hero: '老鬼' });
        game.refresh(g.view(0), true);
        const id = g.players[0].hand.find(id => g.cards[id].color !== '黑');
        for (const key of ['skill/鬼手', '1', String(id)]) game.choose({ key });
        const playing = game.running && game.items.length > 0 && !!document.querySelector('#fxLayer > *');
        document.getElementById('fastForwardBtn').click();
        return playing;
    });
    assert.ok(active);
    await page.waitForFunction(() => !game.showingEvent && game.presentedId === game.lastId, { timeout: 1200 });
    assert.equal(await page.$eval('#fastForwardBtn', b => b.ariaPressed), 'true');
    await checkDurations(page, 0);
    assert.ok(await page.evaluate(() => game.match.prompt.seat === 0 && game.historyEvents().length === game.view.events.length &&
        !document.querySelector('#fxLayer > *') && !document.getElementById('eventProgress').getAnimations().length));
    const before = await soloDecision(page);
    const size = page.viewport();
    for (const [width, height] of [[320, 568], [375, 667], [671, 375], [1280, 800]]) {
        await page.setViewport({ ...size, width, height });
        await checkViewport(page, ['#stepBackBtn', '#pauseBtn', '#fastForwardBtn', '#rulesBtn', '#predictionBtn', '.table-menu summary']);
        assert.ok(await page.evaluate(() => {
            const pause = document.getElementById('pauseBtn').getBoundingClientRect();
            const fast = document.getElementById('fastForwardBtn').getBoundingClientRect();
            return fast.left >= pause.right && fast.top < pause.bottom;
        }));
    }
    await page.setViewport(size);
    await page.click('#pauseBtn');
    await page.$eval('#reviewSlider', el => {
        el.value = el.min;
        el.dispatchEvent(new Event('input'));
    });
    await page.click('#fastForwardBtn');
    await checkDurations(page, 5);
    await page.click('#fastForwardBtn');
    assert.ok(await page.evaluate(() => game.reviewing && !game.running && game.reportIndex === 0));
    await page.click('#pauseBtn');
    assert.ok(await page.evaluate(() => !game.showingEvent && game.presentedId === game.lastId));
    assert.deepEqual(await soloDecision(page), before);
    await page.click('#fastForwardBtn');
    assert.equal(await page.$eval('#fastForwardBtn', b => b.ariaPressed), 'false');
    await checkDurations(page, 5);
}

async function checkPrivateContest(page) {
    const result = await page.evaluate(async () => {
        window.startSoloFixture(87);
        const g = game.match;
        g.move(0, { showAllFactions: false });
        g.move(0, { hero: '老鬼' });
        for (const p of g.players) p.hand = [];
        g.players[0].hand = [21];
        g.players[1].intel = [3, 4];
        // The two blue allies pass. The independent in the earlier seat then stops the third.
        for (const i of [2, 4, 6]) {
            g.players[i].hand = [26 + i];
            g.players[i].probeResults.set(1, { role: g.players[1].role });
        }
        g.driver = g.transmitIntel(g.players[0], 21);
        g.resume();
        g.move(1, { key: 'accept' });
        const frames = [], refresh = game.refresh;
        game.fastForward = true;
        try {
            game.refresh = function (v) {
                refresh.call(this, v);
                if (v.phase === '爭奪') frames.push({
                    turn: v.turn, highlighted: !!document.querySelector('.seat.responding'),
                    timed: !document.getElementById('actionInterval').hidden,
                    caption: document.getElementById('decision').textContent
                });
            };
            game.refresh(g.view(0));
            for (let i = 0; g.prompt && i < 60; i++) await new Promise(requestAnimationFrame);
            const rows = game.historyEvents().filter(e => e.phase === '爭奪' || e.kind === 'intel');
            return { frames, steps: rows.map(e => e.kind), stamps: rows.map(e => game.historyStamp(e)),
                passes: g.actions.filter(a => a.key === 'pass').length };
        } finally {
            delete game.refresh;
            game.fastForward = false;
        }
    });
    assert.ok(result.passes >= 4);
    assert.deepEqual(result.steps, ['intel', 'card', 'acceptIntent']);
    assert.equal(result.frames.length, 2);
    for (const frame of result.frames) {
        assert.deepEqual(frame.turn, []);
        assert.ok(!frame.highlighted && !frame.timed);
        assert.doesNotMatch(frame.caption, /黑玫瑰|譯電員|六姐|打醬油/);
    }
    for (const stamp of result.stamps) assert.doesNotMatch(stamp, /秒/);
}

async function checkRoomPlayback(frame) {
    await frame.waitForFunction(() => game.boardReady && !game.running);
    await frame.click('#predictionBtn');
    await frame.click('#rawPredictions');
    const samples = await frame.evaluate(async () => {
        const v = game.view;
        const sender = v.players[v.active];
        const holder = v.players.find((p) => p.ai && p.alive && !p.role && !p.probeResult && p.i !== sender.i && p.hero !== '刀鋒');
        const badgeForHolder = () => document.querySelector('.seat[data-seat="' + holder.i + '"] .identity').textContent;
        const initialBadge = badgeForHolder();
        const events = [
            { kind: 'turn', seat: sender.i, text: sender.hero + '的回合開始' },
            { kind: 'transmit', seat: sender.i, target: holder.i, text: sender.hero + '發出密電', delivery: '密電', faceUp: false, card: null },
            { kind: 'reject', seat: holder.i, text: holder.hero + '拒收情報，繼續傳往下一家' },
            { kind: 'probe', seat: holder.i, text: '【僅你可見】' + holder.hero + '不符合【潛伏戰線】的試探條件' }
        ].map((e, i) => ({ ...e, id: game.lastId + i + 1, turnNo: v.turnNo + 1 }));
        const model = new Fengsheng.Match(v.players.map(({ name, ai }) => ({ name, ai })), 53);
        model.players[game.seat].role = v.players[game.seat].role;
        const miss = { id: events[3].id, role: null, excluded: ['潛伏戰線'] };
        model.players[game.seat].probeResults.set(holder.i, miss);
        const afterProbe = { id: events[3].id, probs: model.roleProbs(model.players[game.seat]) };
        const before = v.rolePredictions.at(-1);
        const withHolder = (id, odds) => ({ id, probs: before.probs.map((row, i) => i === holder.i ? odds : row) });
        const nearCertain = withHolder(events[1].id, { 潛伏戰線: 0.000001, 軍情處: 0.999998, 打醬油: 0.000001 });
        const afterReject = withHolder(events[2].id, { 潛伏戰線: 0.1, 軍情處: 0.7, 打醬油: 0.2 });
        // A second room update arrives while the first event is still on screen.
        game.syncRoom({ ...v, events: v.events.concat(events[0]) }, game.seat);
        const transit = { sender: sender.i, holder: (holder.i + 1) % v.players.length, dir: 1, delivery: '密電', faceUp: false, cardId: null };
        const intelHistory = [
            ...v.intelHistory, { id: events[0].id, transit: null },
            { id: events[1].id, transit: { ...transit, holder: holder.i } },
            { id: events[2].id, transit: { ...transit, previousHolder: holder.i } }
        ];
        const players = v.players.map((p) => p.i === holder.i ? { ...p, probeResult: { ...miss, history: [miss] } } : p);
        game.syncRoom({ ...v, players, events: v.events.concat(events), rolePredictions: [...v.rolePredictions, nearCertain, afterReject, afterProbe],
            roleProbs: undefined, intelHistory, transit }, game.seat);
        const shown = [];
        while (game.running) {
            const index = game.presentedId - events[0].id;
            if (index === shown.length) {
                const e = events[index];
                const probs = [before, nearCertain, afterReject, afterProbe][index].probs;
                const expected = v.players.filter((p) => p.i !== game.seat).flatMap((p) => Object.values(probs[p.i]));
                const panel = document.getElementById('transitPanel');
                const recipient = panel.querySelector('[data-field="recipient"]')?.textContent;
                const status = [...document.querySelectorAll('#predictionRows th')].find((th) =>
                    th.querySelector('.prediction-seat').textContent.startsWith((holder.i + 1) + ' 號')).querySelector('.prediction-status').textContent;
                const badge = badgeForHolder();
                shown.push({
                    at: game.lastShownAt,
                    roleMatches: index === 3 ? badge.startsWith('私查排除紅方') && badge.startsWith(status) &&
                        !badge.includes('確定') && probs[holder.i].打醬油 > 0 && probs[holder.i].軍情處 > 0 :
                        badge === [initialBadge, '偏藍 >99.99%', '偏藍 70%'][index] && !status.includes('私查'),
                    predictionsMatch: [...document.querySelectorAll('#predictionRows td')].every((cell, n) => cell.textContent === String(expected[n])),
                    readable: document.getElementById('decision').textContent === e.text,
                    intelMatches: index === 0 ? panel.hidden : !panel.hidden && panel.querySelector('[data-field="intel"]').textContent === '顏色未知' &&
                        !panel.querySelector('[data-field="count"]') && recipient.includes(holder.hero) &&
                        (index === 1 ? !recipient.includes('→') : recipient.includes('→') && recipient.includes(v.players[transit.holder].hero)),
                    controlsHidden: !document.querySelector('#actions button'),
                    cardHidden: e.kind !== 'transmit' ||
                        !!document.querySelector('#center .lane-item:first-child .cipher-back')?.getClientRects().length
                });
            }
            await new Promise(requestAnimationFrame);
        }
        const end = performance.now();
        return shown.map((s, i) => ({ ...s, ms: (shown[i + 1]?.at ?? end) - s.at }));
    });
    await frame.click('#predictionDialog [data-close]');
    assert.equal(samples.length, 4);
    for (const [i, ms] of [500, 4000, 2000, 2000].entries()) {
        const s = samples[i];
        assert.ok(s.readable && s.controlsHidden && s.cardHidden && s.predictionsMatch && s.intelMatches && s.roleMatches, JSON.stringify(s));
        assert.ok(s.ms >= ms - 60 && s.ms < ms + 1200, 'expected ' + ms + ' ms, saw ' + s.ms);
    }
    assert.equal(await frame.$eval('#transitPanel', (box) => !box.hidden), true);
    await frame.click('#pauseBtn');
    await frame.click('#stepBackBtn');
    await frame.click('#stepBackBtn');
    const paused = await frame.evaluate(() => {
        const at = game.historyEvents()[0];
        const seat = at.target;
        return [at.id, at.kind, document.querySelector('.seat[data-seat="' + seat + '"] .identity').textContent,
            game.historyEvents().some(e => e.id > at.id), game.eventIntel().holder === seat];
    });
    assert.deepEqual(paused.slice(1), ['transmit', '偏藍 >99.99%', false, true]);
    const newest = await frame.evaluate(() => {
        const v = game.view;
        const next = { ...v.events.at(-1), id: game.lastId + 1, kind: 'turn', seat: game.seat, text: '下一回合' };
        game.syncRoom({ ...v, events: v.events.concat(next), turn: [game.seat] }, game.seat);
        return next.id;
    });
    assert.equal(await frame.evaluate(() => game.presentedId), paused[0]);
    assert.equal(await frame.$eval('#deck', el => el.textContent), '輪到你操作');
    assert.equal(await frame.$('#actions button'), null);
    await frame.click('#stepForwardBtn');
    assert.equal(await frame.evaluate(() => game.historyEvents()[0].kind), 'reject');
    await frame.click('#goLiveBtn');
    assert.deepEqual(await frame.evaluate(() => [game.presentedId, game.reviewing, game.running]), [newest, false, false]);
    console.log('Room playback intervals in milliseconds:', samples.map((s) => Math.round(s.ms)).join(', '));
}

async function checkWideTable(page) {
    const previous = page.viewport();
    await page.setViewport({ width: 1746, height: 814, deviceScaleFactor: 1 });
    try {
        await checkThemeText(page, ['#statusLine', '#agentRosterTitle', '#roleHeading', '#roleGoal', '#heroMeta',
            '#heroDetail b', '.secret-role-banner > span', '#filters [aria-pressed="true"]', '#confirmDraft']);
        await page.click('#rulesBtn');
        await checkThemeText(page, ['#rulesDialog h2', '#rulesDialog .modal-body p', '.game-theme-setting',
            '.game-theme-setting select', '#majorActionSeconds']);
        await page.click('#rulesDialog [data-close]');
        await page.click('#draft [data-choose-art]');
        await checkThemeText(page, ['.art-choice:has(:checked) > span:last-child', '#artNote']);
        await page.click('#artDialog [data-close]');
        await page.evaluate(() => game.openHistory());
        assert.equal(await page.$eval('#copyHistory', el => el.disabled), true);
        await page.click('#logDialog [data-close]');
        await page.evaluate(() => {
            window.startSoloFixture();
            const g = game.match;
            g.move(0, { hero: '大美女' });
            g.draw(g.players[0], g.handSpace(g.players[0]));
            g.prompt.options = g.buildPlayOptions(g.players[0]);
            game.refresh(g.view(0), true);
        });
        await page.waitForFunction(() => game.boardReady && !game.running);
        await checkViewport(page, ['.seat', '#hand [data-card]', '#decision', '#recentNotices li']);
        await checkThemeText(page, ['#round', '.is-phase-active', '.seat-title strong', '.seat-title small', '#phaseTag',
            '#decision', '#notice', '#recentNotices li', '.hand-heading h2', '#myRole', '#hand .fs-card-foot']);
        await page.click('#predictionBtn');
        await checkThemeText(page, ['#predictionPerspective', '.prediction-status', '.prediction-table thead th:nth-child(2)',
            '.prediction-table thead th:nth-child(3)', '#predictionRows td', '#predictionDialog [data-close]']);
        await page.click('#predictionDialog [data-close]');
        const layout = await page.evaluate(() => {
            const rect = id => document.getElementById(id).getBoundingClientRect();
            const hand = [...document.querySelectorAll('#hand [data-card]')].map(e => e.getBoundingClientRect());
            const notice = document.getElementById('notice').closest('.action-feed').getBoundingClientRect();
            return {
                margins: [rect('field').left, innerWidth - rect('field').right],
                emptyDesk: rect('deskZone').width,
                adjacent: rect('decision').right <= notice.left && rect('decision').top < notice.bottom,
                count: hand.length,
                rows: new Set(hand.map(r => r.y)).size
            };
        });
        assert.ok(layout.margins.every(n => n >= 0 && n <= 20));
        assert.equal(layout.emptyDesk, 0);
        assert.ok(layout.adjacent);
        assert.equal(layout.count, 8);
        assert.equal(layout.rows, 1);
        await page.click('#hand [data-card]:last-child');
        assert.ok(await page.$('#hand [data-card]:last-child[aria-pressed=true]'));
        await checkViewport(page, ['#hand [data-card]', '#actions button']);
        for (const [width, height] of [[390, 844], [320, 568]]) {
            await page.setViewport({ width, height, deviceScaleFactor: 1 });
            await page.waitForSelector('#deskZone[popover]');
            await checkViewport(page, ['#hand [data-card]', '#actions [data-clear]']);
            const rows = await page.$$eval('#hand [data-card]', cards => new Set(cards.map(c => c.getBoundingClientRect().top)).size);
            assert.equal(rows, 2);
        }
    } finally {
        await page.setViewport(previous);
    }
}

async function checkPagedScreens(page) {
    const previous = page.viewport();
    try {
        await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1 });
        await page.evaluate(() => window.startSoloFixture());
        await page.click('#draftSeatsBtn');
        await checkViewport(page, ['#draftSeats li', '#draftSeatPanel .draft-file-close']);
        await page.click('#draftSeatPanel .draft-file-close');
        await page.click('#draftFileBtn');
        await revealPage(page, '#heroDetail p:last-child');
        await checkViewport(page, ['#heroDetail p:last-child', '#draftFile .draft-file-close']);
        await page.click('#draftFile .draft-file-close');
        await page.click('#rulesBtn');
        await revealPage(page, '#majorActionSeconds');
        await checkViewport(page, ['#majorActionSeconds', '#rulesDialog [data-close]']);
        await page.click('#rulesDialog [data-close]');

        // One holder can legally accumulate many true cards of the opposite colour.
        // Every Sniper choice must remain clickable even with a full eight-card hand.
        const cards = await page.evaluate(() => {
            const g = game.match;
            g.move(0, { hero: '閃靈' });
            const me = g.players[0], target = g.players[1];
            g.draw(me, g.handSpace(me));
            // After the deal the smaller deck may have too few copies of this colour.
            // Use a fresh deck so the pagination fixture always exercises all 12 choices.
            g.discard.push(...g.pile.splice(0));
            g.openFreshDeck();
            const colour = target.role === '潛伏戰線' ? '藍' : '紅';
            const cards = g.pile.filter(id => g.cards[id].color === colour).slice(0, 12);
            g.pile = g.pile.filter(id => !cards.includes(id));
            target.intel.push(...cards);
            g.prompt.options = g.buildPlayOptions(me);
            g.move(0, { key: 'skill/狙擊' });
            g.move(0, { key: String(target.i) });
            game.refresh(g.view(0), true);
            return cards;
        });
        assert.equal(cards.length, 12);
        await page.waitForSelector('nav[aria-label="桌面操作分頁"]:not([hidden])');
        for (const [width, height] of [[320, 568], [568, 320], [1280, 600], [1746, 814]]) {
            await page.setViewport({ width, height, deviceScaleFactor: 1 });
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
            for (const id of cards) {
                const option = '#actions [data-choice="' + id + '"]';
                await revealPage(page, option);
                await checkViewport(page, [option, '#hand [data-card]']);
            }
        }
        await page.click('#actions [data-choice="' + cards.at(-1) + '"]');
        assert.ok(await page.evaluate(id => !game.match.players[1].intel.includes(id), cards.at(-1)));

        await page.evaluate(() => {
            const g = game.match;
            for (let i = 0; i < 180 && g.prompt && !g.winner; i++) g.move(g.prompt.seat, g.bot());
            game.clearPlayback();
            game.refresh(g.view(0), true);
            clearTimeout(game.botTimer);
            if (document.querySelector('dialog[open]')) document.querySelector('dialog[open]').close();
            game.openHistory();
        });
        const jump = '#logDialog input[aria-label="戰報頁碼"]';
        await checkThemeText(page, ['#historyTitle', '#history .history-row', '#history small', '#copyHistory', jump]);
        for (const [width, height] of [[1746, 814], [1366, 650], [844, 390], [320, 568]]) {
            await page.setViewport({ width, height, deviceScaleFactor: 1 });
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
            await checkViewport(page, [jump, '#copyHistory', '#logDialog [data-close]']);
            const last = await page.$eval(jump, input => Number(input.max));
            assert.ok(last > 2);
            await page.click(jump, {clickCount: 3});
            await page.keyboard.type(String(last));
            await page.keyboard.press('Enter');
            await checkViewport(page, ['#history .history-row:last-child']);
            await page.mouse.wheel({ deltaY: -600 });
            assert.equal(await page.$eval(jump, input => Number(input.value)), last);
            await page.click('#logDialog [data-prev]');
            assert.equal(await page.$eval(jump, input => Number(input.value)), last - 1);
        }
        const expected = await page.$$eval('#history .history-row', rows =>
            rows.map(row => row.firstChild.textContent + '\n' + row.lastChild.textContent).join('\n'));
        assert.ok(expected.includes('\n開局\n') && expected.split('\n').length > 20);
        const currentPage = await page.$eval(jump, el => el.value);
        assert.equal(await copyReport(page), expected);
        assert.equal(await page.$eval(jump, el => el.value), currentPage);
        // LAN tables and restrictive browser settings fall back to a selection inside the open dialog.
        await page.evaluate(() => {
            Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true,
                value: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) });
            document.getElementById('historyCopyStatus').textContent = '';
        });
        try {
            assert.equal(await copyReport(page), expected);
            assert.equal(await page.$eval(jump, el => el.value), currentPage);
            await page.evaluate(() => { document.execCommand = () => false; });
            await page.click('#copyHistory');
            assert.equal(await page.$eval('#historyClipboard', el =>
                el === document.activeElement && !el.hidden && el.value.slice(el.selectionStart, el.selectionEnd)), expected);
            assert.equal(await page.$eval('#historyCopyStatus', el => el.textContent), '請手動複製');
            await page.click('#logDialog [data-close]');
            await page.evaluate(() => game.openHistory());
        } finally {
            await page.evaluate(() => { delete navigator.clipboard.writeText; delete document.execCommand; });
        }
        await page.click('#logDialog [data-next]');
        // A live prepend must preserve the message being read on an older page.
        const anchorId = await page.evaluate(() => {
            const pages = game.dialogPages.get(document.getElementById('logDialog'));
            const anchor = pages.anchor;
            pages.content.prepend(game.historyRow({ id: game.presentedId + 1, text: '下一份電報' }));
            return anchor.dataset.eventId;
        });
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        await checkViewport(page, ['#history [data-event-id="' + anchorId + '"]']);
        await page.click('#logDialog [data-close]');
        await page.evaluate(() => game.score());
        await checkThemeText(page, ['.score-banner strong', '.score-banner p', '.score-list li', '#nextBtn']);
        await page.click('#scoreDialog [data-close]');
    } finally {
        await page.setViewport(previous);
    }
}

async function checkHandPages(page) {
    const original = page.viewport();
    await page.evaluate(() => { window.originalHandView = game.view; });
    try {
        for (const [width, height] of [[390, 844], [320, 568], [568, 320], [1280, 800]]) {
            await page.setViewport({ ...original, width, height });
            for (const count of [9, 16, 17, 24, 8]) {
                const hand = await page.evaluate(count => {
                    const v = window.originalHandView;
                    const hand = FengshengData.cards.slice(0, count).map(c => c.id);
                    const options = hand.slice(-2).map(card => ({ card, key: 'discard/' + card, mode: 'discard' }));
                    game.view = { ...v, options, decision: count, players: v.players.map(p => p.i === game.seat ?
                        { ...p, hand, handCount: count } : p) };
                    game.renderBoard();
                    return hand;
                }, count);
                const pages = Math.ceil(count / 8);
                assert.equal(await page.$eval('#handNav', nav => nav.hidden), pages === 1);
                assert.equal(await page.$$eval('#handNav button', buttons => buttons.length), pages === 1 ? 0 : pages);
                const shown = [];
                for (let i = 1; i <= pages; i++) {
                    if (i > 1) await page.click('#handNav button:nth-child(' + i + ')');
                    if (pages > 1) {
                        assert.equal(await page.$eval('#handNav [aria-current="page"]', el => Number(el.textContent)), i);
                        await checkViewport(page, ['#handNav button', '#hand [data-card]']);
                    }
                    const ids = await page.$$eval('#hand [data-card]', els => els.map(el => Number(el.dataset.card)));
                    assert.equal(ids.length, Math.min(8, count - shown.length));
                    shown.push(...ids);
                }
                assert.deepEqual(shown, pages === 1 ? hand : [...hand.slice(-2), ...hand.slice(0, -2)]);
                assert.deepEqual(await page.evaluate(() => game.view.players[game.seat].hand), hand);
            }
        }
    } finally {
        await page.setViewport(original);
        await page.evaluate(() => {
            game.view = window.originalHandView;
            delete window.originalHandView;
            game.renderBoard();
        });
    }
}

async function checkCardFaces(frame, regularColumns) {
    await frame.waitForFunction(() => game.boardReady && !game.running);
    const problems = await frame.evaluate((regularColumns) => {
        const original = game.view;
        const { cards, colorLabel, endTurnHandLimit: pageSize } = FengshengData;
        const problems = [];
        try {
            for (let start = 0; start < cards.length; start += pageSize) {
                const hand = cards.slice(start, start + pageSize).map((c) => c.id);
                const columns = hand.length <= 6 ? regularColumns : regularColumns === 3 ? 4 : hand.length;
                game.view = {
                    ...original, options: [],
                    players: original.players.map((p) => p.i === game.seat ? { ...p, hand, handCount: hand.length } : p)
                };
                game.renderBoard();
                const shelf = document.getElementById('hand');
                const faces = [...shelf.querySelectorAll('[data-card]')];
                if (!document.getElementById('handNav').hidden || shelf.scrollWidth > shelf.clientWidth ||
                    faces.length !== hand.length || document.getElementById('handCount').textContent !== hand.length + ' / 24 張') {
                    problems.push('hand layout or count at ' + start);
                }
                const bounds = faces.map((face) => face.getBoundingClientRect());
                if (new Set(bounds.map((b) => b.top)).size !== Math.ceil(hand.length / columns)) problems.push('wrong row count');
                for (const [i, face] of faces.entries()) {
                    const c = cards[start + i];
                    const effect = face.querySelector('.fs-card-sub');
                    const box = bounds[i];
                    const title = c.probeTitle?.split(' · ')[1] || c.name;
                    if (c.probe) {
                        const hint = face.querySelector('.fs-probe-hint');
                        const action = FengshengData.probeKinds[c.probe].effect === 'draw' ? '摸 1' : '棄 1';
                        if (!hint?.checkVisibility() || !hint.textContent.includes(action)) problems.push('missing probe hint ' + c.id);
                    }
                    if (face.querySelector('.fs-color-name').textContent !== colorLabel(c.color) ||
                        face.querySelector('.fs-delivery-badge').textContent !== c.delivery ||
                        face.querySelector('.fs-card-title').textContent !== title || effect.textContent !== c.shortRule ||
                        getComputedStyle(face.querySelector('.fs-art')).backgroundImage === 'none') problems.push('wrong face ' + c.id);
                    if (box.top < 0 || box.bottom > innerHeight + 1 || box.left < 0 || box.right > innerWidth || (i % columns && bounds[i - 1].right > box.left) ||
                        parseFloat(getComputedStyle(effect).fontSize) < 15 || effect.clientHeight < effect.scrollHeight ||
                        effect.clientWidth < effect.scrollWidth ||
                        effect.getBoundingClientRect().bottom > face.querySelector('.fs-card-foot').getBoundingClientRect().top + 1) {
                        problems.push('obscured text ' + c.id);
                    }
                }
            }
            const transit = { holder: 1, sender: 0, dir: 1, delivery: '密電', faceUp: false, cardId: null };
            game.view.transit = transit;
            game.renderTransit();
            const panel = document.getElementById('transitPanel');
            if (!panel.querySelector('.cipher-back') || panel.querySelector('[data-color], [data-action], [data-inspect-card]')) {
                problems.push('concealed card exposed');
            }
            const openCard = cards.find((c) => c.delivery === '文本');
            game.view.transit = { ...transit, delivery: '文本', faceUp: true, cardId: openCard.id };
            game.renderTransit();
            panel.querySelector('[data-inspect-card]').click();
            if (document.querySelector('#detailDialog[open] .fs-card-sub')?.textContent !== openCard.shortRule) {
                problems.push('public card cannot be inspected');
            }
            document.getElementById('detailDialog').close();
        } finally {
            game.view = original;
            game.renderBoard();
        }
        return problems;
    }, regularColumns);
    assert.deepEqual(problems, []);
}

(async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'fengsheng-check-'));
    const python = [
        'from pathlib import Path',
        'import sys',
        'from open_server import GameServer, GameHandler',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as server:',
        '    server.data_dir = Path(sys.argv[1])',
        '    print(server.server_port, flush=True)',
        '    server.serve_forever()'
    ].join('\n');
    const srv = spawn('python3', ['-u', '-c', python, temp], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'inherit']
    });
    let browser;
    try {
        const port = (await createInterface({ input: srv.stdout })[Symbol.asyncIterator]().next()).value;
        assert.ok(port);
        const base = 'http://127.0.0.1:' + port;
        browser = await puppeteer.launch({
            headless: true,
            executablePath: process.env.GAME_CHROME,
            ignoreDefaultArgs: ['--hide-scrollbars'],
            args: ['--no-sandbox', '--disable-dev-shm-usage']
        });
        const [a, b] = await Promise.all(
            [0, 1].map(async (n) => {
                const ctx = await browser.createBrowserContext(),
                    p = await ctx.newPage();
                // Keep the human in the first seat with the current deck and ordinary dealer.
                await p.evaluateOnNewDocument(() => {
                    window.startSoloFixture = (version, seed = !version || version >= 146 ? 118 : version >= 140 ? 313 : version >= 138 ? 7 : version >= 128 && version < 135 ? 96 : version < 83 ? 619 : version < 94 ? 3104 : version === 100 ? 22 : 464) => {
                        if (!version) return game.start(seed);
                        game.reset();
                        game.seat = 0;
                        game.match = new Fengsheng.Match(FengshengData.roles.map((_, i) => ({ ai: i > 0, name: '玩家 ' + i })),
                            seed, version, null);
                        game.refresh(game.match.view(0));
                    };
                });
                await p.setViewport(
                    n ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1280, height: 800 }
                );
                return p;
            })
        );
        const errors = [];
        [a, b].forEach((p) => p.on('pageerror', (e) => errors.push(String(e))));
        if (fallback) await mockPoolDownload(b);

        // 1. Check Lobby entry & cover art
        await a.goto(base + '/');
        await a.waitForSelector('a.game-card[href="/fengsheng"] img[src="/assets/fengsheng.webp"]');
        assert.match(await a.$eval('a.game-card[href="/fengsheng"]', el => el.textContent), /各自收集五張紅、藍情報.*只有紅、藍方能獲勝/);
        const starts = [];
        a.on('request', req => {
            if (req.method() === 'POST' && req.url() === base + '/api/fengsheng-benchmark') starts.push(req.postData());
        });
        await a.goto(base + '/fengsheng');
        await Promise.all([a.waitForNavigation(), a.click('a[href="/fengsheng-benchmark"]')]);
        await a.waitForSelector('#benchmark[data-state] button');
        assert.equal(await a.$$eval('.jobs button', buttons => buttons.length), 2);
        assert.equal(await a.$eval('#version', el => el.textContent), 'v' + currentRulesVersion);
        assert.match(await a.$eval('#benchmark .job-note', el => el.textContent), /角色平衡.*不影響實戰配對.*不必上傳/);
        assert.match(await a.$eval('#pool .job-note', el => el.textContent), /依難度搭配陣容.*若想分享.*GitHub/);
        assert.equal(await a.$eval('#poolFile', el => el.textContent), 'games/assets/' + poolFile);
        await a.reload();
        await a.waitForSelector('#pool[data-state] button');
        assert.equal(await a.$eval('#pool progress', el => el.max), 1500);
        assert.match(await a.$eval('#pool', el => el.textContent), /三池，各 500 組/);
        assert.ok(await a.$$eval('#poolBands b', counts => counts.every(el => el.textContent.endsWith(' / 500'))));
        assert.deepEqual(await a.$$eval('#poolBands p', rows => rows.map(row => row.firstChild.textContent)),
            ['50% 池', '55% 池', '60% 池']);
        assert.deepEqual(starts, []);

        // 2. Solo eight-seat mode + mobile layout + hidden identities + direct card-play flow
        await b.goto(base + '/fengsheng?solo=1');
        assert.equal(await b.$eval('.playback-tools', el => el.getClientRects().length), 0);
        assert.equal(await b.$eval('#fastForwardBtn', el => el.getClientRects().length), 0);
        await checkArtStyles(b);
        await checkIndividualArt(b);
        await b.evaluate(() => localStorage.setItem('fengsheng-action-gap', '0.5'));
        await b.reload();
        await b.click('#rulesBtn');
        assert.match(await b.$eval('#deckRules', (el) => el.textContent), /全副 80 張（密電 36、直達 28、文本 16，紅 26、藍 26、黑 28）.*20 張【試探】/);
        assert.match(await b.$eval('#deckRules', (el) => el.textContent), /【直達情報】共 13 張（紅 5、藍 5、黑 3）/);
        assert.match(await b.$eval('#deckRules', (el) => el.textContent), /【調包】共 15 張（紅 3、藍 3、黑 9）/);
        assert.match(await b.$eval('#deckRules', (el) => el.textContent), /【調虎離山】共 15 張（紅 6、藍 6、黑 3）。【退回】共 8 張，當情報傳出時為密電/);
        assert.match(await b.$eval('#contestEffectRule', el => el.textContent), /全桌.*收件人也可以.*追加調虎.*平手.*多一張才跳過一次/);
        assert.match(await b.$eval('#beretRules', el => el.textContent), /抽走最後一張手牌.*每輪拿同一人/);
        assert.match(await b.$eval('#deckRules', (el) => el.textContent), /【真偽莫辨】共 1 張，黑色。.*一副洗好的 80 張新牌/);
        assert.doesNotMatch(await b.$eval('#deckRules', el => el.textContent), /狙擊/);
        assert.match(await b.$eval('#deathRules', el => el.textContent), /閃靈.*【狙擊】.*仍有三張黑情報.*直接陣亡.*【真偽莫辨】.*照常觸發.*【擊殺】/);
        assert.doesNotMatch(await b.$eval('#rulesDialog', el => el.innerText), /不能用【英雄本色】|不觸發【英雄本色】|undefined/);
        assert.match(await b.$eval('#handLimitRule', el => el.textContent), /回合中.*24 張.*回合結束.*8 張/);
        assert.match(await b.$eval('#endDiscardRules', el => el.textContent), /當回合玩家起依座次檢查全場.*再多棄/);
        assert.match(await b.$eval('#winRules', el => el.textContent), /開局每人發三張.*打醬油.*固定摸三張/);
        assert.match(await b.$eval('#winRules', el => el.textContent), /第 9 輪結束.*個人持有.*最高張數.*陣亡人數，少者勝.*全隊己方情報總數.*三項都相同時，後手陣營獲勝.*陣亡隊員的情報仍計入.*線報員的任何真情報和偽造師的黑情報.*打醬油不列入/);
        assert.match(await b.$eval('#specialRules', (el) => el.textContent), /線報員收齊三張真情報/);
        assert.match(await b.$eval('#intelVisibilityRules', (el) => el.textContent), /【速譯】私下查看這張情報.*前兩次查看.*抽走最後一張/);
        assert.doesNotMatch(await b.$eval('#inspectIntelRule', el => el.textContent), /傳譯|至少兩張|undefined/);
        assert.match(await b.$eval('#privateProbeRules:not([hidden])', el => el.textContent), /潛伏補給、盤查潛伏.*軍情補給、盤查軍情.*自選棄一張.*沒有反應.*【拷問】【隔牆有耳】.*照常結算.*重鑄.*不限次數.*不觸發任何技能/);
        assert.match(await b.$eval('#privateProbeRules', el => el.textContent), /共 20 張，全部為密電.*各 5 張（紅 2、藍 2、黑 1）/);
        assert.doesNotMatch(await b.$eval('#privateProbeRules', el => el.textContent), /城府/);
        assert.match(await b.$eval('#heroicDrawRule', el => el.textContent), /【英雄本色】.*真偽莫辨.*第三黑陣亡也可反擊.*【不屈】.*存活.*摸兩張牌.*【英雄】.*指定另一人摸六張.*再摸三張/);
        assert.match(await b.$eval('#turnBurnRules:not([hidden])', el => el.innerText), /禮服蒙面人、小馬哥與怪盜九九.*自己回合摸牌前.*自動燒毀.*最早收到的一張普通黑情報/);
        assert.match(await b.$eval('#turnSkillRules:not([hidden])', el => el.textContent), /妙手.*偷天.*不能燒毀黑情報（進階）.*合謀.*三次.*刀鋒.*黑玫瑰.*精明.*多摸一張.*空手.*四張/);
        assert.match(await b.$eval('#advancedBlackRules:not([hidden])', el => el.textContent),
            /【血染玫瑰】.*黑情報（進階）.*照常觸發收黑技能.*【愛情】一次.*【狙擊】要消耗兩次.*【偷天】不能燒毀.*累計兩次摸牌/);
        assert.match(await b.$eval('#scentBurnRule:not([hidden])', el => el.textContent), /【餘香】也不能燒毀進階黑/);
        assert.match(await b.$eval('#blackPlacementRules:not([hidden])', el => el.innerText), /【血染玫瑰】.*摸牌前.*黑色手牌.*黑情報（進階）.*每回合限一次.*不額外摸牌/);
        assert.match(await b.$eval('#drawSupportRules:not([hidden])', el => el.textContent), /手牌仍為零.*至少摸三張.*精明.*四張.*愛情.*選四張手牌交給.*自己摸四張/);
        assert.ok(await b.$('#roseDrawRule[hidden]'));
        assert.match(await b.$eval('#refillRules:not([hidden])', el => el.textContent),
            /^老金【棄卒保帥】.*每次受他人干擾.*指定一名其他存活角色摸六張牌，然後自己摸三張牌。每人每輪限指定一次。略過時不摸牌。/);
        assert.ok(await b.$eval('#refillBonusRule', el => el.hidden));
        assert.match(await b.$eval('#perfumeRules:not([hidden])', el => el.textContent), /攻守兼備.*第一次摸 4 張.*第二次摸 3 張.*開局.*一輪.*調香.*摸 3 張.*摸 4 張.*餘香.*狙擊.*確認陣亡/);
        assert.match(await b.$eval('#winRules', el => el.textContent), /打醬油 BOT 彼此不相認.*紅、藍情報合計至少 5 張.*不公布.*牌局繼續.*阻止紅藍雙方.*只有紅、藍方能獲勝/);
        assert.doesNotMatch(await b.$eval('#winRules', el => el.textContent), /選角/);
        assert.match(await b.$eval('#winRules', el => el.textContent), /打醬油不能對紅方或藍方使用角色技能.*一般發報與出牌照常/);
        assert.equal(await b.$eval('#humanOnlyHeroes', el => el.textContent), '四名特殊角色僅供真人選用。紅方、藍方和打醬油 BOT 都能選用 16 名經典角色。');
        assert.equal(await b.$eval('#majorActionSeconds', (e) => e.value), '4');
        await checkDurations(b, 4);
        await b.select('#majorActionSeconds', '5');
        await b.reload();
        await b.click('#rulesBtn');
        assert.equal(await b.$eval('#majorActionSeconds', (e) => e.value), '5');
        await checkDurations(b, 5);
        await b.click('#rulesDialog [data-close]');
        await checkLureContest(b);
        await checkFastForward(b);
        await checkPrivateContest(b);
        await b.click('#rulesBtn');
        await b.select('#majorActionSeconds', '4');
        await b.click('#rulesDialog [data-close]');
        const freshCard = await b.evaluate(() => {
            window.startSoloFixture();
            const g = game.match, owner = g.players[0];
            g.discard.push(...g.pile.splice(0, g.pile.length - 1));
            g.move(0, { hero: '線報員' });
            game.refresh(g.view(0), true);
            const id = owner.hand.find(cid => g.cards[cid].originalFace != null);
            const displayed = document.querySelector('#hand [data-card="' + id + '"] .fs-card-title').textContent;
            game.inspectCard(id);
            const inspected = document.querySelector('#detailTitle').textContent;
            document.querySelector('#detailDialog').close();
            return { displayed, name: g.cards[id].probeTitle?.split(' · ')[1] || g.cards[id].name, inspected, summary: g.cardSummary(id),
                replenished: g.events.some(e => e.kind === 'shuffle'),
                shown: game.view.events.some(e => e.kind === 'shuffle'),
                history: game.historyEvents().some(e => e.kind === 'shuffle'),
                meter: document.querySelector('#self .intel-meters').textContent };
        });
        assert.equal(freshCard.replenished, true);
        assert.equal(freshCard.shown, false);
        assert.equal(freshCard.history, false);
        assert.equal(freshCard.displayed, freshCard.name);
        assert.equal(freshCard.inspected, freshCard.summary);
        assert.match(freshCard.meter, /真 0\/3/);
        await b.evaluate(() => game.start(1));
        assert.match(await b.$eval('#draftStatus', (el) => el.textContent), /選角完成後決定 BOT 陣營與先手/);
        assert.equal(await b.$eval('#openingMode', el => el.textContent), '待配對');
        assert.ok(await b.evaluate(count => {
            const pool = window['FengshengOpeningsV' + Fengsheng.currentRulesVersion];
            return pool.openings.length === count && pool.sourceHash && pool.sourceHash === window.FengshengOpeningHash;
        }, fallback ? 1 : 1500));
        assert.deepEqual(await b.$eval('#difficulty', el => [el.disabled, el.value, ...Array.from(el.options, o => o.value)]),
            [false, '50', '60', '55', '50', '45', '40']);
        const chosenHero = await b.evaluate(() => game.hero);
        await b.select('#difficulty', '40');
        assert.deepEqual(await b.evaluate(() => [game.hero, game.view.difficulty, game.view.active]), [chosenHero, 40, null]);
        assert.match(await b.$eval('#openingDetail', el => el.textContent), /困難.*40%/);
        const draftViewport = b.viewport();
        await b.setViewport({ ...draftViewport, width: 568, height: 320 });
        await checkViewport(b, ['#difficulty', '#showAllFactions', '#showSoyFaction', '#confirmDraft', '#generals [data-hero]:first-child']);
        await b.setViewport(draftViewport);
        // Copy a legally dealt BOT and keep the original character on the seat title.
        await b.evaluate(() => window.startSoloFixture());
        assert.equal(await b.$eval('#showAllFactions', el => el.checked), true);
        assert.deepEqual(await b.$$eval('#draftSeats .identity', els => els.map(el => el.textContent)),
            await b.evaluate(() => game.match.players.map(p => p.ai ? 'BOT · 待分配' : p.role)));
        await b.click('#showSoyFaction');
        assert.deepEqual(await b.evaluate(() => [game.view.showSoyFaction, document.querySelector('#showAllFactions').checked,
            game.view.players.filter(p => p.role).length]), [true, false, 1]);
        await b.click('#showAllFactions');
        assert.equal(await b.$eval('#showSoyFaction', el => el.checked), false);
        await b.click('#showAllFactions');
        assert.equal(await b.$eval('#showAllFactions', el => el.checked), false);
        assert.equal(await b.evaluate(() => game.view.players.filter(p => p.role).length), 1);
        await b.click('#showAllFactions');
        assert.equal(await b.evaluate(() => game.view.showAllFactions && game.view.players.filter(p => p.role).length), 1);
        assert.deepEqual(await b.$$eval('#filters button', els => els.map(e => e.textContent)), ['所有角色', '特殊角色']);
        assert.equal(await b.$$eval('#generals [data-hero]', els => els.length), 20);
        await b.click('[data-pack="特殊角色"]');
        assert.deepEqual(await b.$$eval('#generals [data-hero]', els => els.map(e => e.dataset.hero)),
            ['攝影師', '偽造師', '線報員', '千面人']);
        for (const [hero, skill] of [['攝影師', '復寫'], ['偽造師', '以假亂真'], ['線報員', '捷報'], ['千面人', '易容']]) {
            await b.click('#generals [data-hero="' + hero + '"]');
            assert.match(await b.$eval('#heroDetail', el => el.textContent), new RegExp(skill));
            await expandDraftSkills(b, hero);
            if (hero === '線報員') assert.match(await b.$eval('#roleGoal', el => el.textContent), /三張真情報/);
            assert.match(await b.$eval('#draftPortrait', el => getComputedStyle(el).backgroundImage), /fengsheng-role-back.webp/);
        }
        await b.click('#confirmDraft');
        assert.ok(await b.evaluate(() => game.match.players[0].hero === '千面人' && game.match.players.slice(1).every(p => !FengshengData.heroes[p.hero].special)));
        assert.equal(await b.$eval('#openingMode', el => el.textContent), '一般配平');
        await b.waitForSelector('#actions [data-choice="skill/易容"]');
        await b.click('#actions [data-choice="skill/易容"]');
        const copied = await b.evaluate(() => game.view.players.find(p => p.ai));
        await b.click('#rivals .seat.target[data-seat="' + copied.i + '"]');
        await b.waitForFunction(hero => !game.running && !game.items.length && game.view.players[0].hero === hero, {}, copied.hero);
        assert.ok((await b.$eval('#self .seat-title', el => el.textContent)).includes('千面人・' + copied.hero));
        await b.click('#inspectBtn');
        assert.match(await b.$eval('#detail', el => el.textContent), /易容.*本輪已使用/);
        await b.click('#detailDialog [data-close]');
        await b.evaluate(() => game.start(1));
        for (const [hero, rule] of [
            ['小馬哥', /英雄本色.*真偽莫辨.*第三黑陣亡也可反擊/], ['閃靈', /狙擊.*收下情報時.*每局兩次.*黑情報（進階）需消耗兩次/],
            ['黑玫瑰', /血染玫瑰.*摸牌前.*黑色手牌.*黑情報（進階）.*每回合限一次.*不額外摸牌.*精明.*一般摸三張.*空手時摸四張/], ['怪盜九九', /陰謀.*傳出情報.*至多兩張.*可重複選同一人.*陽謀.*收到普通或進階黑情報/],
            ['老鬼', /鬼手.*每局一次.*另一名存活角色/],
            ['禮服蒙面人', /英雄.*普通或進階黑情報.*其他存活角色摸六張牌.*再摸三張牌.*悼亡.*有人陣亡.*含自己.*補至八張.*可選自己/],
            ['老金', /棄卒保帥.*每次受他人干擾時，可指定一名其他存活角色摸六張牌，然後自己摸三張牌。每人每輪限指定一次/],
            ['致命香水', /攻守兼備.*第一次摸 4 張.*第二次摸 3 張.*調香.*摸 3 張.*摸 4 張.*餘香.*陣亡時.*存活角色.*一張情報.*黑情報（進階）/],
            ['六姐', /搜取.*每局限一次.*有人陣亡後.*佈局.*一張手牌.*自己或其他存活角色.*拷問.*試探.*結算後.*隨機抽取對方至多兩張手牌。每回合對每人限一次/],
            ['職業殺手', /擊殺.*普通或進階黑情報.*第三張黑情報陣亡.*改摸兩張牌.*【狙擊】救下.*追加一張普通黑情報.*追加不算收黑.*【狙擊】燒毀.*陣亡技能照常發動/],
            ['老槍', /自己的回合.*一張手牌.*最多三次.*重複選同一人/], ['大美女', /愛情.*每回合.*自己或他人.*燒毀.*選四張手牌交給.*自己摸四張牌/],
            ['貝雷帽', /妙手.*隨機抽取他人一張手牌.*抽走最後一張.*偷天.*一張真情報.*燒毀自己一張普通黑.*每輪都可選同一人/],
            ['刀鋒', /亮劍.*無法被【調包】.*密令.*精明.*多摸一張.*空手.*四張/], ['情報處長', /每當場上有【試探】結算.*摸一張牌/]
        ]) {
            await b.$eval('#generals [data-hero="' + hero + '"]:enabled', button => button.click());
            await expandDraftSkills(b, hero);
            assert.doesNotMatch(await b.$eval('#draft', el => el.textContent), /打醬油|機密任務/, hero);
            const detail = await b.$eval('#heroDetail', el => el.textContent);
            assert.match(detail, rule);
            if (hero !== '小馬哥') assert.doesNotMatch(detail, /真偽莫辨/);
            else assert.match(detail, /不屈.*存活.*摸兩張牌/);
            const origin = await b.$eval('#heroOrigin', el => el.textContent);
            assert.equal(origin.includes('真人專用'), false, hero);
            assert.doesNotMatch(detail, /城府|玫瑰黑/, hero);
            if (hero === '職業殺手') assert.doesNotMatch(detail, /第一輪|盲打|BOT/);
            assert.doesNotMatch(detail, /undefined/, hero);
            if (['怪盜九九', '禮服蒙面人'].includes(hero)) assert.match(detail, /收到普通或進階黑情報.*摸牌前，自動燒毀一張普通黑情報/);
        }
        await revealPage(b, '[data-hero="譯電員"]');
        await b.click('[data-hero="譯電員"]');
        await expandDraftSkills(b, '譯電員');
        assert.doesNotMatch(await b.$eval('#draft', el => el.textContent), /打醬油|機密任務/);
        const readerDetail = await b.$eval('#heroDetail', el => el.textContent);
        assert.match(readerDetail, /私下查看.*主動收下後若被他人【調包】.*可改為拒收.*每回合前兩次查看時.*抽取他的一張手牌.*抽走最後一張/);
        assert.doesNotMatch(readerDetail, /傳譯|至少兩張|undefined/);
        await draft(b, '黑玫瑰');
        assert.equal(await b.$eval('#openingMode', el => el.textContent), '平衡開局');
        assert.ok(await b.evaluate(() => {
            const record = game.match.record();
            const first = game.match.events.find(e => e.kind === 'turn').seat;
            // Exercise replay with the pool removed. The subsequent solo skill fixtures
            // also exercise the ordinary dealer, which puts the human on turn one.
            delete window['FengshengOpeningsV' + Fengsheng.currentRulesVersion];
            const replay = Fengsheng.Match.replay(record);
            return record.opening?.firstSeat === first && game.view.players.every(p => p.role) &&
                JSON.stringify(replay.view(0)) === JSON.stringify(game.match.view(0));
        }));
        await checkFlashProbe(b);
        // Ordinary deal with Perfume and a BOT 職業殺手.
        await b.evaluate(() => window.startSoloFixture(undefined, 118));
        assert.equal(await b.$eval('#openingMode', el => el.textContent), '缺開局池');
        await b.select('#difficulty', '55');
        assert.equal(await b.$eval('#openingMode', el => el.textContent), '偏易估配');
        assert.match(await b.$eval('#openingDetail', el => el.textContent), /未實測/);
        await b.select('#difficulty', '50');
        assert.equal(await b.$eval('#showAllFactions', (el) => el.checked), true);
        // Uncheck to verify hidden-identity prediction badges on the battle board as well.
        await b.click('#showAllFactions');
        const myDealtRole = await b.$eval('#roles .identity', (el) => el.textContent);
        assert.ok(['潛伏戰線', '軍情處'].includes(myDealtRole));
        assert.match(await b.$eval('#draftStatus', (el) => el.textContent), /請選擇你的特工/);
        assert.equal(await b.$eval('#roleHeading', el => el.textContent), '你的陣營');
        assert.equal(await b.$('#draft .secret-mission'), null);
        assert.equal(await b.$$eval('#draftSeats li', (els) => els.length), 8);
        await checkPredictions(b);
        const portrait = b.viewport();
        await b.setViewport({ ...portrait, width: 320, height: 568 });
        await draft(b, '老鬼');
        assert.match(await b.$eval('#openingDetail', el => el.textContent), /缺少開局池，使用一般配平/);
        await b.setViewport(portrait);
        await b.waitForFunction(() => !game.running && game.view.phase === '佈局' && game.view.turn.includes(0));
        assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        // Every BOT can be one of the three opponents, two allies or two independents.
        const openingBadges = await b.$$eval('#rivals .seat', seats => seats.map(el => ({
            hero: game.view.players[Number(el.dataset.seat)].hero, badge: el.querySelector('.identity').textContent
        })));
        assert.equal(openingBadges.length, 7);
        const opposing = myDealtRole === '潛伏戰線' ? '偏藍 ' : '偏紅 ';
        assert.ok(openingBadges.some(p => p.hero === '職業殺手'));
        for (const p of openingBadges) assert.equal(p.badge, opposing + '42.86%');
        await b.evaluate(() => game.detail(game.view.players.find(p => p.hero === '黑玫瑰').i));
        assert.match(await b.$eval('#detail .secret-mission', el => el.textContent), /技能只能在原有目標中選自己或已確認的另一名打醬油/);
        await b.click('#detailDialog [data-close]');
        const perfume = await b.evaluate(() => game.view.players.find(p => p.hero === '致命香水').i);
        assert.match(await b.$eval('#rivals [data-seat="' + perfume + '"] .perfume-status', el => el.textContent), /^補牌剩 \d 次下次摸 [34] 張$/);
        await b.click('#rivals [data-mark-seat="' + perfume + '"]');
        assert.equal(await b.$eval('#campDialog [data-mark="打醬油"]', el => el.disabled), false);
        await b.click('#campDialog [data-close]');
        assert.equal(await b.$eval('#self .seat .identity', (el) => el.textContent), myDealtRole);

        await checkRivals(b, 2);
        await checkPredictions(b);
        await checkCardFaces(b, 3);
        await checkHandPages(b);
        await checkCampMarks(b);

        // Click first playable hand card -> verify action buttons & cancel button appear
        await b.click('#hand .sg-handcard:not(.inactive)');
        await b.waitForSelector('#actions [data-clear]');
        assert.equal(await b.$eval('#inspectBtn', (el) => el.textContent), '選牌詳情');
        const selected = await b.$eval('#hand [aria-pressed=true]', (el) => el.dataset.card);
        await checkDecisionReview(b);
        await b.click('#rivals [data-mark-seat="1"]');
        await b.click('#campDialog [data-mark="潛伏戰線"]');
        assert.equal(await b.$eval('#hand [aria-pressed=true]', el => el.dataset.card), selected);
        await b.click('#rivals [data-mark-seat="1"]');
        await b.click('#campDialog [data-mark=""]');
        await b.click('#inspectBtn');
        await checkViewport(b, ['#detailDialog[open] .fs-card-timing', '#detailDialog[open] .fs-card-sub']);
        await b.click('#detailDialog [data-close]');
        assert.equal(await b.$eval('#hand [aria-pressed=true]', (el) => el.dataset.card), selected);
        const sendBtn = await b.$('#actions button.confirm');
        assert.ok(sendBtn, 'transmit intel button shown');
        await sendBtn.click();
        if ((await b.$$('.seat.target')).length > 0) {
            await b.click('.seat.target');
        }
        await b.waitForFunction(() => game.view.events.some((e) =>
            e.kind === 'transmit' && game.presentedId === e.id && document.getElementById('decision').textContent === e.text
        ));
        await checkPauseAndStep(b);
        await checkUndo(b);
        await checkSpentSkill(b);
        await checkV124SkillUses(b);
        await checkSearch(b);
        await checkLove(b);
        await checkRoundBurn(b);
        await checkProtectedBurnReport(b);
        await checkTurnBurnReport(b, 49);
        await checkTurnBurnReport(b, 53);
        await checkInterrogation(b);
        await checkMultiInterrogation(b);
        await checkAutomaticTranslation(b);
        await checkTranslationTransfer(b);
        await checkReconsiderSwap(b);
        await checkRoseUses(b);
        await checkRoseEnergy(b);
        await checkThiefPair(b, 99);
        await checkThiefPair(b, 123);
        await checkDirectKill(b);
        await checkSniperUses(b);
        await checkProtectedSniper(b);
        await checkHeroDraw(b);
        await checkMourningRefill(b);
        await checkLingeringScent(b);
        await checkLoyalty(b);
        await checkZhenwei(b);
        await checkJinRefill(b);
        await checkJinGift(b);
        await checkEndTurnDiscard(b);
        await checkOffTurnDiscard(b);
        await checkCollusion(b);
        await checkBeret(b);
        await checkPerfumeDraw(b);
        await checkDirectSendAndSwap(b);
        await checkBladeSeal(b);
        await checkRecipientPreview(b);
        await checkInterceptThenSwap(b);
        await checkPrivateProbe(b);
        await checkFactionProbe(b);
        await checkConditionalProbe(b);
        await checkMarkPriority(b);
        await checkBeretMarks(b);
        await checkBurnRescue(b);
        await checkBurnRescue(b, true);
        await checkResponseOrder(b);
        await checkRoundLimit(b, 120);
        await checkRoundLimit(b, 122);
        console.log('Solo eight-seat mobile layout, hidden identities and intel transmission verified');

        // 3. Eight-seat room (2 humans + 6 BOTs) with hidden identities and free character choice
        await a.goto(base + '/fengsheng?solo=1');
        if (fallback) {
            await a.waitForFunction(status => window.game?.view?.openingStatus === status, {}, fallback);
            await mockPoolDownload(a);
        }
        // The new-round button can pick up a pool that was built while the page was open.
        await a.evaluate(() => {
            delete window['FengshengOpeningsV' + Fengsheng.currentRulesVersion];
            window.startSoloFixture();
            document.getElementById('restart').click();
        });
        await a.waitForFunction(() => game.view.openingStatus === 'ready');
        // Keep the same first-seat fixture for the wide and paged hand layouts.
        await a.evaluate(() => {
            window['FengshengOpeningsV' + Fengsheng.currentRulesVersion].sourceHash = 'outdated';
            window.startSoloFixture();
        });
        assert.equal(await a.$eval('#openingMode', el => el.textContent), '池待更新');
        await checkWideTable(a);
        await checkPagedScreens(a);
        await a.goto(base + '/fengsheng');
        assert.match(await a.$eval('#seatPreview', el => el.textContent), /彼此不相認.*紅、藍情報合計至少 5 張.*牌局繼續/);
        assert.deepEqual(await a.$$eval('#humanCount option', (opts) => opts.map((o) => o.value)), ['1', '2', '3', '4', '5', '6']);
        const hostSize = a.viewport();
        await a.setViewport({ width: 320, height: 568, deviceScaleFactor: 1 });
        await checkViewport(a, ['#humanCount', '#createRoom button', '.join-by-code button']);
        await a.select('#humanCount', '2');
        await Promise.all([a.waitForNavigation(), a.click('#createRoom button')]);
        await a.waitForSelector('#copyInvite');
        for (const [width, height] of [[320, 568], [568, 320], [844, 390], [1366, 650], [1746, 814]]) {
            await a.setViewport({ width, height, deviceScaleFactor: 1 });
            await checkViewport(a, ['.roster li', '.roster button', '#startRoom', '#copyInvite']);
        }
        await a.setViewport(hostSize);
        await b.goto(a.url());
        await b.waitForSelector('#joinRoom:enabled');
        await b.click('#joinRoom');
        await a.waitForSelector('#startRoom:enabled');
        await a.click('#startRoom');
        const roomFrame = async (p) => (await p.waitForSelector('#roomTableFrame.ready')).contentFrame();
        let [host, guest] = await Promise.all([a, b].map(roomFrame));
        await checkViewport(a, ['#roomTableFrame']);
        await checkViewport(b, ['#roomTableFrame']);

        await guest.click('#draft [data-choose-art]');
        await guest.click('#artDialog [value="return"]');
        await guest.select('#artTarget', '黑玫瑰');
        await guest.click('#artDialog [value="collector"]');
        await guest.click('#artDialog [data-close]');
        assert.equal(await host.evaluate(() => document.documentElement.dataset.fengshengArt), 'standard');
        const roseArt = frame => frame.$eval('[data-hero="黑玫瑰"] .agent-portrait', el => getComputedStyle(el).backgroundImage);
        assert.match(await roseArt(host), /fengsheng-agents\.webp/);
        assert.match(await roseArt(guest), /fengsheng-collector-agents\.webp/);
        await b.waitForSelector('.room-cover img[src="/assets/fengsheng-return-table.webp"]');
        assert.equal(await host.evaluate(() => game.view.active), null);
        assert.equal(await guest.evaluate(() => game.view.active), null);
        assert.equal(await host.$eval('#showAllFactions', el => el.checked), true);
        assert.equal(await guest.$eval('#showAllFactions', el => el.checked), true);
        for (const frame of [host, guest]) {
            assert.ok(await frame.$eval('#difficulty', el => el.disabled && !el.getClientRects().length));
            assert.equal(await frame.$eval('#fixedDifficulty', el => el.innerText), '多人固定平衡');
        }
        assert.ok(await host.evaluate(() => game.view.showAllFactions && game.view.players.every(p => !!p.role === !p.ai)));
        assert.ok(await guest.evaluate(() => game.view.showAllFactions && game.view.players.every(p => !!p.role === !p.ai)));
        await draft(host, '黑玫瑰');
        await guest.waitForFunction(() => !!game.view.draft);
        await guest.click('#showAllFactions');
        await guest.waitForFunction(
            () => !game.view.showAllFactions && document.querySelector('[data-draft-seat="0"] .identity')?.textContent === '已選角 · 暗置'
        );
        assert.equal(await guest.evaluate(() => game.view.players.filter(p => p.role).length), 1);
        await draft(guest, '六姐');
        await guest.waitForFunction(() => game.view.events.some((e) => e.kind === 'turn'));
        const starter = await guest.evaluate(() => game.view.events.find(e => e.kind === 'deal').seat);
        const mode = await guest.evaluate(() => game.view.openingStatus);
        if (fallback) assert.equal(mode, fallback);
        else assert.ok(['pool', 'adapted'].includes(mode));
        await Promise.all([a.reload(), b.reload()]);
        [host, guest] = await Promise.all([a, b].map(roomFrame));
        assert.ok(await host.evaluate(() => game.view.showAllFactions && game.view.players.every(p => p.role)));
        assert.ok(await guest.evaluate(() => !game.view.showAllFactions));
        assert.equal(await guest.evaluate(() => document.documentElement.dataset.fengshengArt), 'return');
        await host.click('.table-menu summary');
        assert.equal(await host.$eval('#undoBtn', el => el.getClientRects().length), 0);
        await host.click('.menu-panel [data-choose-art]');
        await host.click('#artDialog [value="blacklist"]');
        await host.click('#artDialog [data-close]');
        await host.waitForSelector('#hand .fs-art');
        const handArt = await host.$$eval('#hand .fs-art', tiles => tiles.map(tile => ({
            action: tile.closest('.fs-card').dataset.action, image: getComputedStyle(tile).backgroundImage
        })));
        for (const {action, image} of handArt) {
            assert.ok(image.includes('fengsheng-blacklist-' + (action === '直達情報' ? 'back' : 'cards') + '.webp'));
        }
        assert.match(await guest.$eval('#self .agent-portrait', el => getComputedStyle(el).backgroundImage), /fengsheng-return-agents\.webp/);
        assert.match(await guest.$eval('#rivals [data-seat="0"] .agent-portrait', el => getComputedStyle(el).backgroundImage), /fengsheng-collector-agents\.webp/);
        assert.match(await host.$eval('#self .agent-portrait', el => getComputedStyle(el).backgroundImage), /fengsheng-blacklist-agents\.webp/);

        for (const [page, frame] of [[a, host], [b, guest]]) {
            await frame.waitForFunction(() => document.querySelectorAll('.seat').length === 8);
            assert.equal(await frame.evaluate(() => game.view.openingStatus), mode);
            assert.equal(await frame.evaluate(() => game.view.events.find((e) => e.kind === 'turn').seat), starter);
            await checkViewport(frame, ['.seat', '#hand [data-card]']);
            const rivalBadges = await frame.$$eval('#rivals .seat', (els) => els.map((el) => ({
                badge: el.querySelector('.identity').textContent, role: game.view.players[Number(el.dataset.seat)].role
            })));
            const myBadge = await frame.$eval('#self .seat .identity', (el) => el.textContent);
            assert.equal(rivalBadges.length, 7);
            assert.ok(rivalBadges.every(({ badge, role }) => role ? badge === role : /偏|尚難判定|推算確定/.test(badge)));
            assert.ok(['潛伏戰線', '軍情處'].includes(myBadge));
            const opening = await frame.evaluate(() => { game.openHistory(); return game.view.events[0].text; });
            assert.ok((await copyReport(page, frame)).includes('\n' + opening));
            await frame.click('#logDialog [data-close]');
        }
        assert.equal(await host.evaluate(() => game.view.players.find((p) => p.hero === '黑玫瑰').i), 0);
        assert.ok(await guest.evaluate(() => game.view.players.some((p) => !p.ai && p.hero === '六姐') &&
            game.view.players.every(p => !p.ai || FengshengData.canDraftHero(FengshengData.heroes[p.hero], p, game.view.rulesVersion))));
        await checkRivals(host, 7);
        await checkRivals(guest, 2);
        await checkPredictions(host);
        await checkPredictions(guest);
        await checkCardFaces(host, 6);
        await b.bringToFront();
        assert.equal(await guest.$eval('#majorActionSeconds', (e) => e.value), '4');
        await guest.waitForFunction(() => game.boardReady && !game.running);
        // A human host cannot be soy in the deal. The guest can still
        // make that private note and retain it on reconnect.
        const peer = 0;
        const marker = '#rivals [data-mark-seat="' + peer + '"]';
        await guest.click(marker);
        const mark = '打醬油';
        await guest.click('#campDialog [data-mark="' + mark + '"]');
        assert.equal(await guest.evaluate(i => game.view.players[i].role, peer), null);
        assert.equal(await host.$('[data-mark-seat]'), null);
        assert.equal(await host.evaluate(() => game.campMarks.size), 0);
        await b.reload();
        guest = await roomFrame(b);
        await guest.waitForSelector(marker);
        assert.equal(await guest.evaluate((i, role) => game.predictionsAtEvent()[i][role], peer, mark), 1);
        assert.match(await guest.$eval(marker, el => el.textContent), /100%/);
        await guest.click(marker);
        await guest.click('#campDialog [data-mark=""]');
        assert.equal(await guest.evaluate(() => game.campMarks.size), 0);
        await guest.click(marker);
        await guest.click('#campDialog [data-mark="' + mark + '"]');
        assert.equal(await guest.evaluate(() => {
            const v = game.view;
            if (!game.campMarks.size || !sessionStorage.getItem(game.markStorage)) return false;
            game.syncRoom({ ...v, round: v.round + 1 }, game.seat);
            const cleared = !game.campMarks.size && !sessionStorage.getItem(game.markStorage);
            game.syncRoom(v, game.seat);
            return cleared;
        }), true);
        await checkRoomPlayback(guest);
        await guest.click('#fastForwardBtn');
        await checkDurations(guest, 0);
        assert.equal(await host.$eval('#fastForwardBtn', b => b.ariaPressed), 'false');
        assert.ok(await guest.evaluate(() => {
            const v = game.view;
            const events = ['draw', 'reject', 'skill'].map((kind, i) => ({ ...v.events.at(-1),
                id: game.lastId + i + 1, kind, text: kind }));
            game.syncRoom({ ...v, events: v.events.concat(events) }, game.seat);
            return game.presentedId === events.at(-1).id && !game.showingEvent &&
                game.historyEvents().length === game.view.events.length && !document.querySelector('#fxLayer > *');
        }));
        await guest.click('#fastForwardBtn');
        await checkDurations(guest, 4);
        await guest.click('#rulesBtn');
        await guest.select('#majorActionSeconds', '5');
        await checkDurations(guest, 5);
        await guest.click('#rulesDialog [data-close]');
        console.log('Multiplayer eight-seat hidden-identity room draft verified');
        assert.deepEqual(errors, []);
    } finally {
        if (browser) await browser.close();
        srv.kill();
        await rm(temp, { recursive: true, force: true });
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});

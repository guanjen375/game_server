// RGB is stored above its matching grayscale matte in one video frame. Both planes
// consequently share the same presentation timestamp on Chromium, Firefox and Safari.
(() => {
    'use strict';
    const chapters = [
        ['亮將與發牌', 17.2, 20.9, 'deal'],
        ['選定目標與飛牌', 38.95, 45.8, 'card'],
        ['贈花', 45.75, 48.1, 'rose'],
        ['舉杯', 55.35, 57.62, 'bottle'],
        ['爆竹', 66.82, 68.65, 'firework'],
        ['劉焉 · 圖射', 138.75, 141.56, 'cutin'],
        ['五穀豐登', 156.68, 161.3, 'harvest'],
        ['殺與瀕死', 247.45, 250.25, 'strike'],
        ['選取手牌', 271.82, 273.7, 'zone'],
        ['屯田判定', 338.95, 340.58, 'judge'],
        ['鐵索橫置', 480.1, 482.4, 'chain'],
        ['一破 · 臥龍出山', 311.13, 313.54, 1],
        ['雙連 · 一戰成名', 417.72, 420.77, 2],
        ['三連 · 舉世皆驚', 520.08, 523.14, 3],
        ['四連 · 天下無敵', 541.52, 545.02, 4],
        ['五連 · 誅天滅地', 573.88, 577.63, 5],
        ['六連 · 誅天滅地', 608.92, 612.67, 6],
        ['七連 · 誅天滅地', 661.32, 665.07, 7],
        ['傲視群雄', 665.88, 669.48, 'victory'],
        ['投擲雞蛋', 371.63, 374.05, 'egg'],
        ['雷光指向', 381.35, 381.95, 'lightning'],
        ['身分與選將', 0, 17.2, 'draft']
    ];
    const root = new URL('.', document.currentScript.src);
    const asset = (name) => new URL('sanguosha-' + name, root).href;
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const D = window.SanguoshaData || {};
    const faceIndex = Object.fromEntries(Object.keys(D.faces || {}).map((name, i) => [name, i]));
    const backArt = Object.keys(D.faces || {}).length || 44;
    function cardMeta(name) {
        if (!name || !D.slot) return '';
        if (D.weapon?.[name]) return '範圍 ' + D.weapon[name];
        const slot = D.slot(name);
        if (slot === '防具') return '防具';
        if (slot === '防禦馬') return '+1 馬';
        if (slot === '進攻馬') return '-1 馬';
        if (D.delayed?.includes(name)) return '延時';
        return '';
    }
    function equipShort(name) {
        if (!name || !D.slot) return name || '';
        if (D.weapon?.[name]) return '⚔' + name + ' ' + D.weapon[name];
        const slot = D.slot(name);
        if (slot === '防具') return '🛡' + name;
        if (slot === '防禦馬') return '+1 ' + name;
        if (slot === '進攻馬') return '-1 ' + name;
        return name;
    }
    const judgeShort = (name) => ({ 樂不思蜀: '樂', 兵糧寸斷: '兵', 閃電: '電' })[name] || (name || '').slice(0, 1);
    const phases = ['準備', '判定', '摸牌', '出牌', '棄牌', '結束'];
    function renderPhaseBar(el, current) {
        if (!el) return;
        el.replaceChildren(
            ...phases.map((p) => {
                const item = document.createElement('span');
                item.textContent = p;
                if (p === current) {
                    item.className = 'is-phase-active';
                    item.setAttribute('aria-current', 'step');
                }
                return item;
            })
        );
    }
    function cardElement(spec = {}) {
        const {
            name = '',
            rawName = '',
            suit = '',
            rank = '',
            pip = '',
            red = D.red ? D.red(suit) : false,
            as = '',
            back = false,
            badge = '',
            srText = ''
        } = spec;
        const el = document.createElement('span');
        if (back) {
            el.className = 'playing-card recorded-back';
            el.style.setProperty('--cx', ((backArt % 8) * 100) / 7 + '%');
            el.style.setProperty('--cy', Math.floor(backArt / 8) * 20 + '%');
            el.setAttribute('aria-label', '牌背');
            return el;
        }
        const artName = faceIndex[name] != null ? name : faceIndex[as] != null ? as : '';
        const art = artName ? faceIndex[artName] : null;
        const hasOlImg = art == null && /^[a-z0-9_]+$/i.test(rawName);
        el.className =
            art != null ? 'playing-card' : hasOlImg ? 'playing-card token-card ol-art-card' : 'playing-card token-card';
        if (art != null) {
            el.style.setProperty('--cx', ((art % 8) * 100) / 7 + '%');
            el.style.setProperty('--cy', Math.floor(art / 8) * 20 + '%');
        } else if (hasOlImg) {
            el.style.setProperty('--card-img', 'url("/assets/noname/image/card/' + rawName + '.png")');
        }
        const rankText = rank !== '' && rank != null ? (D.rank ? D.rank(rank) : rank) : '';
        const label = [suit + rankText || pip, name || as].filter(Boolean).join(' ') || '卡牌';
        el.setAttribute('aria-label', label);
        if (srText) {
            const sr = document.createElement('span');
            sr.className = 'sr-only';
            sr.textContent = srText;
            el.append(sr);
        }
        if (suit || rankText || pip) {
            const pipEl = document.createElement('b');
            pipEl.className = 'pip' + (red ? ' red' : '');
            pipEl.setAttribute('aria-hidden', srText ? 'true' : 'false');
            if (suit && rankText !== '') {
                pipEl.append(
                    document.createTextNode(String(rankText)),
                    Object.assign(document.createElement('span'), { textContent: suit })
                );
            } else {
                pipEl.textContent = pip;
            }
            el.append(pipEl);
        }
        if (art == null && !hasOlImg && (name || as)) {
            const title = document.createElement('strong');
            title.className = 'token-title';
            if (srText) title.setAttribute('aria-hidden', 'true');
            title.textContent = name || as;
            el.append(title);
        } else if (hasOlImg && (name || as)) {
            const title = document.createElement('strong');
            title.className = 'ol-card-title';
            if (srText) title.setAttribute('aria-hidden', 'true');
            title.textContent = name || as;
            el.append(title);
        }
        const meta = badge || cardMeta(name || as);
        if (meta && !(as && name && as !== name)) {
            const tag = document.createElement('small');
            tag.className = 'card-meta';
            tag.setAttribute('aria-hidden', 'true');
            tag.textContent = meta;
            el.append(tag);
        }
        if (as && (!name || as !== name)) {
            const asEl = document.createElement('b');
            asEl.className = 'card-as';
            asEl.textContent = srText ? '當' + as : as;
            el.append(asEl);
        }
        return el;
    }
    function laneCard(entry) {
        const wrap = document.createElement('div');
        wrap.className = 'lane-item' + (entry.past ? ' is-past' : '');
        const card = entry.cardEl || cardElement(entry);
        if (entry.who || entry.what) {
            const stamp = document.createElement('span');
            stamp.className = 'lane-stamp';
            if (entry.who) stamp.append(Object.assign(document.createElement('b'), { textContent: entry.who }));
            if (entry.what) {
                const line = document.createElement('small');
                if (entry.verb) {
                    const v = document.createElement('em');
                    v.textContent = entry.verb;
                    line.append(v, document.createTextNode(entry.what));
                } else line.textContent = entry.what;
                stamp.append(line);
            }
            card.append(stamp);
        }
        wrap.append(card);
        return wrap;
    }
    const heroArt = (h) => h?.hidden ? "background:#495449" : Number.isInteger(h?.olIndex)
        ? "background-image:url(/assets/sanguosha-ol-art-" + Math.floor(h.olIndex / 64) + ".webp);background-size:800% 800%;background-position:" + (h.olIndex % 8) * 100 / 7 + "% " + (Math.floor(h.olIndex / 8) % 8) * 100 / 7 + "%"
        : h.portrait
        ? 'background-image:url(' + new URL(h.portrait,root).href + ');background-size:cover;background-position:center top'
        : '--gx:' + ((h.i % 10) * 100) / 9 + '%;--gy:' + (Math.floor(h.i / 10) * 100) / 6 + '%';
    function recordedSegment(event) {
        if (event.kind === 'card' && event.targets?.some((seat) => seat !== event.seat)) {
            return event.as === '雷殺' ? [381.35, 381.82] : [121.25, 121.8];
        }
        if (event.kind === 'judge' && event.skill !== '屯田') return null;
        if (event.kind === 'harvest' && event.text !== '五穀豐登') return null;
        let kind = event.kind;
        if (kind === 'emote') kind = event.effect;
        if (kind === 'streak') kind = event.count;
        if (kind === 'damage') return [248.76, 249.2];
        if (kind === 'card') return null;
        const chapter = chapters.find((entry) => entry[3] === kind);
        return chapter && [chapter[1], chapter[2]];
    }
    function node(className, txt) {
        const el = document.createElement('div');
        el.className = className;
        if (txt) el.textContent = txt;
        return el;
    }
    function animate(el, keys, time, opts = {}) {
        const a = el.animate(keys, { duration: time, fill: 'both', easing: 'linear', ...opts });
        return a.finished.catch(() => {});
    }
    function renderer(canvas) {
        const gl = canvas.getContext('webgl', {
            alpha: true,
            premultipliedAlpha: false,
            antialias: false,
            powerPreference: 'low-power'
        });
        if (gl) {
            const shader = (type, src) => {
                const s = gl.createShader(type);
                gl.shaderSource(s, src);
                gl.compileShader(s);
                return s;
            };
            const pr = gl.createProgram();
            gl.attachShader(
                pr,
                shader(
                    gl.VERTEX_SHADER,
                    'attribute vec2 p; varying vec2 uv; void main(){gl_Position=vec4(p,0.,1.);uv=vec2(p.x+1.,1.-p.y)*.5;}'
                )
            );
            gl.attachShader(
                pr,
                shader(
                    gl.FRAGMENT_SHADER,
                    'precision mediump float; varying vec2 uv; uniform sampler2D movie; void main(){vec3 c=texture2D(movie,vec2(uv.x,uv.y*.5)).rgb;float a=texture2D(movie,vec2(uv.x,(uv.y+1.)*.5)).r;gl_FragColor=vec4(c,a<.026?0.:a);}'
                )
            );
            gl.linkProgram(pr);
            gl.useProgram(pr);
            const b = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, b);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
            const pos = gl.getAttribLocation(pr, 'p');
            gl.enableVertexAttribArray(pos);
            gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            for (const [p, v] of [
                [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
                [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
                [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
            ])
                gl.texParameteri(gl.TEXTURE_2D, p, v);
            return (video) => {
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            };
        }
        const ctx = canvas.getContext('2d'),
            buffer = document.createElement('canvas'),
            b = buffer.getContext('2d', { willReadFrequently: true });
        return (video) => {
            const w = canvas.width,
                h = canvas.height;
            if (buffer.width !== w || buffer.height !== h * 2) {
                buffer.width = w;
                buffer.height = h * 2;
            }
            b.drawImage(video, 0, 0, w, h * 2);
            const pix = b.getImageData(0, 0, w, h),
                mask = b.getImageData(0, h, w, h);
            for (let i = 0; i < pix.data.length; i += 4) pix.data[i + 3] = mask.data[i] < 7 ? 0 : mask.data[i];
            ctx.putImageData(pix, 0, 0);
        };
    }
    class Effects {
        constructor(field, layer, cardNode) {
            this.field = field;
            this.layer = layer;
            this.cardNode = cardNode;
            this.epoch = 0;
            this.canvas = document.createElement('canvas');
            this.canvas.className = 'movie-plane';
            this.video = document.createElement('video');
            this.video.playsInline = true;
            this.video.preload = 'auto';
            this.video.muted = true;
        }
        reset() {
            this.epoch++;
            this.stopMovie?.();
            this.stopOriginal?.();
            this.layer.replaceChildren();
            this.layer.style.background = '';
        }
        rect(seat) {
            const card = this.field.querySelector('[data-seat="' + seat + '"]'),
                outer = this.field.getBoundingClientRect();
            const box = card?.getBoundingClientRect() || outer;
            return {
                x: box.left - outer.left + box.width / 2,
                y: box.top - outer.top + box.height / 2,
                w: box.width,
                h: box.height
            };
        }
        place(el, x, y, w, h) {
            Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
            this.layer.append(el);
            return el;
        }
        async playOriginal(segment, sound) {
            let video = this.original;
            if (!video) {
                video = this.original = document.createElement('video');
                video.className = 'original-cinematic';
                video.playsInline = true;
                video.preload = 'metadata';
                video.src = asset('reference.mp4');
            }
            const [start, end] = segment;
            video.muted = !sound;
            video.style.visibility = 'hidden';
            this.layer.append(video);
            return new Promise((resolve) => {
                let finished = false,
                    timer,
                    frame;
                const done = (played) => {
                    if (finished) return;
                    finished = true;
                    clearTimeout(timer);
                    if (frame != null) video.cancelVideoFrameCallback?.(frame);
                    video.onloadedmetadata =
                        video.onseeked =
                        video.ontimeupdate =
                        video.onerror =
                        video.onended =
                            null;
                    video.pause();
                    video.remove();
                    this.stopOriginal = null;
                    resolve(played);
                };
                const watch = (_now, metadata) => {
                    if (metadata.mediaTime >= end) return done(true);
                    frame = video.requestVideoFrameCallback(watch);
                };
                const play = () => {
                    video.onseeked = null;
                    video.style.visibility = 'visible';
                    video.play().catch(() => {
                        video.muted = true;
                        video.play().catch(() => done(false));
                    });
                    if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(watch);
                    video.ontimeupdate = () => {
                        if (video.currentTime >= end) done(true);
                    };
                    clearTimeout(timer);
                    timer = setTimeout(() => done(video.currentTime > start + 0.1), (end - start + 4) * 1000);
                };
                const seek = () => {
                    if (video.readyState >= 2 && Math.abs(video.currentTime - start) < 0.008) return play();
                    video.onseeked = play;
                    video.currentTime = start;
                };
                this.stopOriginal = () => done(true);
                video.onerror = () => done(false);
                video.onended = () => done(true);
                timer = setTimeout(() => done(false), 5000);
                if (video.readyState >= 1) seek();
                else {
                    video.onloadedmetadata = seek;
                    video.load();
                }
            });
        }
        async movie(name, box, darkTime = 0, sound = false, onReady) {
            this.stopMovie?.();
            const video = this.video,
                c = this.canvas;
            const epoch = this.epoch;
            const dim = node('fx-dim');
            if (darkTime) this.layer.append(dim);
            this.place(c, box.x, box.y, box.w, box.h);
            if (!this.draw) this.draw = renderer(c);
            video.muted = !sound;
            video.src = asset(name + '.mp4');
            return new Promise((resolve) => {
                let stopped = false,
                    id,
                    deadline;
                const done = () => {
                    if (stopped) return;
                    stopped = true;
                    clearTimeout(deadline);
                    if (video.cancelVideoFrameCallback && id) video.cancelVideoFrameCallback(id);
                    else cancelAnimationFrame(id);
                    video.onloadeddata = null;
                    video.onended = null;
                    video.onerror = null;
                    video.ontimeupdate = null;
                    video.pause();
                    c.remove();
                    dim.remove();
                    this.stopMovie = null;
                    resolve();
                };
                const paint = () => {
                    if (stopped || epoch !== this.epoch) return done();
                    if (video.readyState >= 2) {
                        try {
                            this.draw(video);
                        } catch {
                            return done();
                        }
                    }
                    if (darkTime) dim.style.opacity = video.currentTime < darkTime ? '.50' : '0';
                    id = video.requestVideoFrameCallback
                        ? video.requestVideoFrameCallback(paint)
                        : requestAnimationFrame(paint);
                };
                this.stopMovie = done;
                video.onended = video.onerror = done;
                video.onloadeddata = () => {
                    if (stopped) return;
                    const density = Math.min(2, window.devicePixelRatio || 1);
                    c.width = Math.min(video.videoWidth, Math.max(2, Math.round(box.w * density)));
                    c.height = Math.min(video.videoHeight / 2, Math.max(2, Math.round(box.h * density)));
                    paint();
                    if (!stopped) onReady?.();
                    video.play().catch(() => {
                        video.muted = true;
                        video.play().catch(done);
                    });
                    clearTimeout(deadline);
                    deadline = setTimeout(done, Math.max(4000, (video.duration || 3) * 1000 + 3500));
                };
                deadline = setTimeout(done, 9000);
                video.load();
            });
        }
        streak(n, sound) {
            const broad = n >= 5;
            const w = this.field.clientWidth,
                h = this.field.clientHeight;
            const rect = broad ? [100, 0, 1570, 996] : [160, 245, 1488, 552],
                span = [0, 126, 166, 166, 192, 208, 208, 208][n] / 60;
            return this.movie(
                'streak-' + n,
                {
                    x: (w * rect[0]) / 1770,
                    y: (h * rect[1]) / 996,
                    w: (w * rect[2]) / 1770,
                    h: (h * rect[3]) / 996
                },
                span,
                sound
            );
        }
        localMovie(name, seat, sound) {
            const pos = this.rect(seat);
            const zoom = { rose: 1.46, firework: 1.85, bottle: 1.1, strike: 1.04 }[name] || 1;
            const w = pos.w * zoom,
                h = pos.h * (name === 'firework' ? 1.33 : 1.12);
            return this.movie(name, { x: pos.x - w / 2, y: pos.y - h / 2, w, h }, 0, sound);
        }
        async fly(e, from, point, back = false) {
            const w = this.field.clientWidth,
                h = this.field.clientHeight,
                cardH = Math.max(35, h * 0.19),
                cardW = (cardH * 160) / 216;
            const travel = this.cardNode(e.card ?? e.cardFace, e.as, back);
            travel.classList.add('fx-card');
            this.place(travel, point.x - cardW / 2, point.y - cardH / 2, cardW, cardH);
            await animate(
                travel,
                [
                    {
                        transform:
                            'translate(' + (from.x - point.x) + 'px,' + (from.y - point.y) + 'px) scale(.59)',
                        opacity: 0.55
                    },
                    { transform: 'translate(0,0) scale(1)', opacity: 1, offset: 0.65 },
                    { opacity: 1 }
                ],
                420,
                { easing: 'cubic-bezier(.21,.67,.26,1)' }
            );
            travel.remove();
        }
        async bolt(from, to, lightning = false) {
            if (!from || !to) return;
            const dx = to.x - from.x,
                dy = to.y - from.y,
                d = Math.hypot(dx, dy);
            if (d < 3) return;
            const host = node('bolt-path');
            this.place(host, from.x, from.y, d, 1);
            host.style.transform = 'rotate(' + Math.atan2(dy, dx) + 'rad)';
            const img = document.createElement('img');
            img.src = asset(lightning ? 'pink-bolt.webp' : 'bolt.webp');
            img.alt = '';
            host.append(img);
            await animate(
                img,
                [
                    { left: '0%', width: '5%', opacity: 0 },
                    { left: '4%', width: '40%', opacity: 1, offset: 0.18 },
                    { left: '35%', width: '65%', opacity: 1, offset: 0.67 },
                    { left: '100%', width: '0%', opacity: 0 }
                ],
                385
            );
            host.remove();
        }
        async deal(players, me) {
            const others = players.filter((p) => p.i !== me);
            await Promise.all(
                others.map(async (p, i) => {
                    const box = this.rect(p.i),
                        w = box.w * 0.62,
                        h = (w * 196) / 145;
                    const fan = node('fx-dealt-hand');
                    this.place(fan, box.x - box.w * 0.49, box.y - h / 2, box.w, h);
                    for (let index = 0; index < 4; index++) {
                        const card = this.cardNode(null, null, true);
                        Object.assign(card.style, {
                            left: index * box.w * 0.12 + 'px',
                            width: w + 'px',
                            height: h + 'px'
                        });
                        fan.append(card);
                    }
                    await animate(
                        fan,
                        [
                            { opacity: 0, transform: 'scale(.7)' },
                            { opacity: 1, transform: 'scale(1)', offset: 0.18 },
                            { opacity: 1, transform: 'scale(1)', offset: 0.7 },
                            { opacity: 0, transform: 'scale(.8)' }
                        ],
                        660 + i * 125
                    );
                    fan.remove();
                })
            );
        }
        async egg(from, to, sound) {
            const epoch = this.epoch,
                projectile = document.createElement('img'),
                size = from.w * 0.35;
            projectile.src = asset('egg.webp');
            projectile.alt = '';
            this.place(projectile, from.x - size / 2, from.y - size / 2, size, size * 1.08);
            const dx = to.x - from.x,
                dy = to.y - from.y;
            await animate(
                projectile,
                [
                    { transform: 'scale(.3)', opacity: 0 },
                    { transform: 'scale(1)', opacity: 1, offset: 0.14 },
                    { transform: 'translate(0,0)', offset: 0.48 },
                    {
                        transform:
                            'translate(' + dx * 0.5 + 'px,' + (dy * 0.5 - size * 0.46) + 'px) rotate(35deg)',
                        offset: 0.74
                    },
                    { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(70deg)' }
                ],
                870
            );
            projectile.remove();
            if (epoch !== this.epoch) return;
            const w = to.w * 0.87;
            return this.movie('splat', { x: to.x - w / 2, y: to.y - w / 2, w, h: w }, 0, sound);
        }
        async ribbon(text, seat) {
            const p = this.rect(seat),
                tag = node('fx-skill', text);
            this.place(tag, p.x - p.w * 0.85, p.y - p.h * 0.1, p.w * 1.7, p.h * 0.33);
            await animate(
                tag,
                [
                    { transform: 'scale(1.55)', opacity: 0 },
                    { transform: 'scale(1)', opacity: 1, offset: 0.24 },
                    { opacity: 1, offset: 0.75 },
                    { opacity: 0 }
                ],
                600
            );
            tag.remove();
        }
        async panel(text, ids, back = false) {
            const el = node('fx-reveal-panel');
            const title = node('fx-panel-title', text);
            el.append(title);
            const row = node('fx-panel-cards');
            el.append(row);
            for (const id of ids || []) row.append(this.cardNode(id, null, back));
            this.layer.append(el);
            await animate(
                el,
                [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }],
                1050
            );
            el.remove();
        }
        async victory(e, v, me, sound) {
            const w = this.field.clientWidth,
                h = this.field.clientHeight;
            const camps = window.SanguoshaData.camps;
            const won = camps[v.players[me].role] === v.winner;
            const who = won
                ? v.players[me]
                : v.players.find((p) => camps[p.role] === v.winner && p.alive) || v.players[me];
            const sheet = node('fx-victory'),
                sash = node('fx-victory-sash'),
                portrait = node('portrait victory-portrait'),
                word = document.createElement('img');
            portrait.style = heroArt(who.art || window.SanguoshaData.heroes[who.hero]);
            word.src = asset('victory.webp');
            word.alt = '';
            sheet.append(sash, portrait, word);
            this.place(sheet, 0, 0, w, h);
            const caption = node('victory-caption');
            caption.append(node('victory-who', who.name + ' · ' + who.hero), node('victory-result', e.text));
            this.place(caption, w * 0.644, h * 0.437, w * 0.28, h * 0.17);
            await Promise.all([
                animate(
                    sheet,
                    [
                        { backgroundColor: '#09090a00' },
                        { backgroundColor: '#09090ab8', offset: 0.15 },
                        { backgroundColor: '#09090ab8' }
                    ],
                    920
                ),
                animate(
                    portrait,
                    [
                        { transform: 'rotate(11deg) scale(1.4)', filter: 'brightness(3)', opacity: 0 },
                        {
                            transform: 'rotate(11deg) scale(1.14)',
                            filter: 'brightness(2.2)',
                            opacity: 1,
                            offset: 0.12
                        },
                        { transform: 'rotate(11deg) scale(1)', filter: 'brightness(1)', offset: 0.3 },
                        { transform: 'rotate(11deg)' }
                    ],
                    1100
                ),
                animate(
                    caption,
                    [{ opacity: 0 }, { opacity: 0, offset: 0.52 }, { opacity: 1, offset: 0.78 }, { opacity: 1 }],
                    1400
                ),
                this.movie('ending', { x: 0, y: 0, w, h }, 0, sound, () => {
                    sash.hidden = true;
                    word.hidden = true;
                })
            ]);
            sheet.remove();
            caption.remove();
        }
        async play(e, v, me, sound, original = false) {
            const segment = original && recordedSegment(e);
            if (segment && (await this.playOriginal(segment, sound))) return;
            const w = this.field.clientWidth,
                h = this.field.clientHeight,
                from = this.rect(e.seat ?? me),
                laneEl = this.field.querySelector('.card-lane'),
                laneBox = laneEl?.getBoundingClientRect(),
                outerBox = laneBox && this.field.getBoundingClientRect(),
                center =
                    laneBox && laneBox.height > 0
                        ? {
                              x: laneBox.left - outerBox.left + laneBox.width / 2,
                              y: laneBox.top - outerBox.top + laneBox.height / 2
                          }
                        : { x: w * 0.5, y: h * 0.52 };
            const to = e.target != null ? this.rect(e.target) : null;
            switch (e.kind) {
                case 'streak':
                    return this.streak(Math.min(7, e.count), sound);
                case 'cutin':
                    return this.movie(
                        'cutin',
                        { x: (w * 965) / 1770, y: (h * 293) / 996, w: (w * 804) / 1770, h: (h * 703) / 996 },
                        0,
                        sound
                    );
                case 'emote':
                    return e.effect === 'egg'
                        ? this.egg(from, to, sound)
                        : this.localMovie(e.effect, e.target, sound);
                case 'lightning':
                    return this.bolt(from, to, true);
                case 'victory':
                    return this.victory(e, v, me, sound);
                case 'deal':
                    return this.deal(v.players, me);
                case 'draw': {
                    if (e.opening) return;
                    const travel = [];
                    for (let i = 0; i < Math.min(e.count, 4); i++)
                        travel.push(
                            this.fly({}, { x: w * 0.84, y: h * 0.12 }, { x: from.x + i * 2, y: from.y }, true)
                        );
                    return Promise.all(travel);
                }
                case 'card':
                case 'response':
                case 'gain':
                case 'show': {
                    if (e.kind === 'gain' && e.source != null) return this.fly(e, this.rect(e.source), from);
                    const line = e.kind === 'card' ? (e.targets || []).filter((t) => t !== e.seat) : [];
                    await Promise.all([
                        this.fly(e, e.providedBy == null ? from : this.rect(e.providedBy), center),
                        ...line.map((t) =>
                            this.bolt(
                                from,
                                this.rect(t),
                                e.as === '雷殺' || (e.as === '殺' && v.players[t].hp <= 1)
                            )
                        )
                    ]);
                    break;
                }
                case 'zone':
                    return this.panel('選擇一張手牌', [null, null, null, null], true);
                case 'judge':
                case 'pindian':
                case 'harvest':
                    return this.panel(
                        e.skill || { pindian: '拼點', harvest: e.text, judge: '判定' }[e.kind],
                        e.cards || [e.card, e.second].filter((id) => id != null)
                    );
                case 'damage':
                case 'loss': {
                    const victim = this.field.querySelector('[data-seat="' + e.seat + '"]');
                    victim?.animate(
                        [
                            { filter: 'brightness(1.7) saturate(1.6)', translate: '-3px 0' },
                            { filter: 'brightness(1)', translate: '3px 0' },
                            { translate: '0 0' }
                        ],
                        280
                    );
                    return this.localMovie('strike', e.seat, sound);
                }
                case 'skill': {
                    if (e.skill === '圖射') return this.play({ ...e, kind: 'cutin' }, v, me, sound, original);
                    if (
                        ['涅槃', '業炎', '亂武', '神憤', '鑿險', '志繼', '魂姿', '拜印', '若愚'].includes(e.skill)
                    ) {
                        const x = from.x < w * 0.5 ? 0 : w * 0.55;
                        const art = node('portrait fx-general');
                        art.style = heroArt(v.players[e.seat].art || window.SanguoshaData.heroes[v.players[e.seat].hero]);
                        this.place(art, x + w * 0.08, h * 0.26, w * 0.26, h * 0.73);
                        await Promise.all([
                            animate(
                                art,
                                [
                                    { opacity: 0, transform: 'translateX(18%)' },
                                    { opacity: 1, transform: 'none', offset: 0.2 },
                                    { opacity: 1, offset: 0.83 },
                                    { opacity: 0 }
                                ],
                                2420
                            ),
                            this.movie('flare', { x, y: h * 0.29, w: w * 0.46, h: h * 0.71 }, 0, sound),
                            this.ribbon(e.skill, e.seat)
                        ]);
                        art.remove();
                        return;
                    }
                    return this.ribbon(e.skill, e.seat);
                }
                case 'heal':
                    return this.ribbon('回復體力', e.seat);
                case 'dying':
                    return this.ribbon('救我…', e.seat);
                case 'death':
                    return this.ribbon(e.role + '陣亡', e.seat);
                case 'turn':
                case 'flip':
                case 'chain': {
                    const obj = this.field.querySelector('[data-seat="' + e.seat + '"]');
                    if (e.kind === 'flip')
                        obj?.animate([{ rotate: 'y 0deg' }, { rotate: 'y 90deg' }, { rotate: 'y 0deg' }], 400);
                    return delay(e.kind === 'turn' ? 190 : 340);
                }
            }
        }
    }
    window.SanguoshaFx = {
        Effects,
        chapters,
        heroArt,
        asset,
        cardElement,
        laneCard,
        cardMeta,
        equipShort,
        judgeShort,
        renderPhaseBar
    };
})();

(() => {
    'use strict';
    // Traditional-to-simplified character pairs from the OL names and skills (ICU Traditional-Simplified).
    const forms = new Map(
        `
        並并 乾干 亂乱 佈布 佔占 俠侠 倉仓 偽伪 傑杰 備备 傳传 傷伤 傾倾 儀仪 儉俭 儼俨 內内 凱凯 則则 剛刚 劉刘 劍剑 動动
        務务 勢势 勵励 協协 厭厌 厲厉 參参 吳吴 呂吕 問问 啓启 啟启 喪丧 喬乔 單单 嘯啸 嚴严 囂嚣 國国 圍围 圖图 執执 堅坚
        塵尘 墾垦 壞坏 奪夺 奮奋 妝妆 婦妇 嫻娴 嬰婴 孫孙 學学 宮宫 寢寝 實实 寧宁 審审 寬宽 寵宠 寶宝 將将 專专 對对 師师
        帶带 幣币 幹干 廣广 弒弑 張张 強强 彈弹 彌弥 彥彦 從从 復复 徵征 徹彻 惡恶 愾忾 憤愤 憮怃 憲宪 憶忆 應应 懷怀 懸悬
        戰战 戲戏 挾挟 捨舍 掃扫 採采 揚扬 撫抚 擁拥 擄掳 擇择 擊击 據据 擷撷 敵敌 斂敛 斬斩 斷断 於于 時时 晉晋 暉晖 曄晔
        曠旷 書书 會会 東东 梟枭 棲栖 楊杨 業业 極极 榮荣 構构 槍枪 樂乐 樓楼 標标 機机 櫪枥 權权 欽钦 歷历 歸归 殘残 殤殇
        殫殚 殺杀 毀毁 決决 淪沦 淵渊 渙涣 渾浑 溫温 滅灭 滿满 漢汉 漸渐 潛潜 潤润 潰溃 澤泽 濟济 濬浚 瀾澜 無无 煩烦 熒荧
        熲颎 營营 燼烬 爭争 牽牵 狹狭 狽狈 獨独 獰狞 獲获 獵猎 獷犷 獻献 瑤瑶 環环 璽玺 瓏珑 瓚瓒 異异 當当 疇畴 癘疠 發发
        皚皑 盜盗 盞盏 盡尽 盧卢 眾众 矯矫 礪砺 祕秘 禍祸 禕祎 禪禅 禮礼 禰祢 稱称 積积 窮穷 竊窃 竪竖 筆笔 節节 範范 篋箧
        篤笃 簡简 籌筹 籙箓 籬篱 糧粮 紀纪 約约 紅红 納纳 純纯 紘纮 紹绍 結结 絕绝 統统 綜综 維维 綱纲 綺绮 綻绽 綿绵 締缔
        緣缘 緩缓 練练 縈萦 縛缚 縝缜 縱纵 績绩 織织 繕缮 繡绣 繼继 纏缠 羅罗 羈羁 羣群 義义 聖圣 聯联 聲声 聽听 肅肃 腸肠
        膽胆 臥卧 臨临 臺台 興兴 舉举 艷艳 茲兹 荊荆 莧苋 華华 著着 蒔莳 蓋盖 蔣蒋 蔭荫 薦荐 藪薮 蘇苏 蘭兰 處处 虛虚 虜虏
        蛻蜕 蝕蚀 蟬蝉 蠱蛊 蠻蛮 術术 衛卫 衝冲 補补 襲袭 見见 視视 覽览 觀观 訂订 計计 討讨 訓训 設设 許许 詐诈 詔诏 詖诐
        詞词 詠咏 詡诩 詩诗 詭诡 該该 誅诛 誕诞 誘诱 語语 誠诚 誡诫 說说 調调 諉诿 論论 諛谀 諤谔 諫谏 諶谌 諷讽 諸诸 謀谋
        謖谡 謙谦 謝谢 謠谣 謬谬 譏讥 譖谮 識识 譙谯 譚谭 議议 護护 譽誉 變变 讓让 讖谶 豐丰 貞贞 貪贪 貴贵 費费 賀贺 賁贲
        賂赂 賄贿 資资 賈贾 賑赈 賜赐 賞赏 賢贤 賦赋 贈赠 趙赵 趨趋 跡迹 車车 軋轧 軍军 軻轲 載载 輓挽 輔辅 輕轻 輜辎 輪轮
        輸输 辯辩 連连 進进 運运 過过 達达 遜逊 遠远 適适 遲迟 遷迁 選选 遺遗 遼辽 還还 鄉乡 鄧邓 醜丑 釁衅 釋释 釘钉 釵钗
        銀银 銘铭 銳锐 鋒锋 錦锦 鍾钟 鎮镇 鏈链 鏡镜 鐘钟 鐮镰 鐵铁 鑄铸 鑊镬 鑒鉴 鑿凿 長长 閃闪 閉闭 開开 間间 閭闾 閱阅
        閻阎 闕阙 關关 闞阚 陣阵 陰阴 陳陈 陸陆 險险 隱隐 雙双 雛雏 雞鸡 離离 難难 雲云 霧雾 靈灵 靚靓 韋韦 韓韩 韜韬 響响
        順顺 頌颂 預预 頓顿 頰颊 顏颜 顧顾 風风 颯飒 飄飘 飛飞 飾饰 饋馈 馬马 馭驭 馮冯 馳驰 駁驳 駐驻 駑驽 駒驹 駕驾 騁骋
        騎骑 騭骘 騰腾 驁骜 驅驱 驍骁 驕骄 驚惊 鬥斗 魯鲁 魴鲂 鮑鲍 鱗鳞 鳳凤 鳴鸣 鳶鸢 鴆鸩 鴦鸯 鴻鸿 鷹鹰 鸞鸾 黃黄 點点
        黷黩 齊齐 龍龙 龐庞
    `
            .trim()
            .split(/\s+/u)
            .map((pair) => [...pair])
    );
    const aliases = new Map([
        [55, '张昭张弘'],
        [574, '沉雅'],
        [663, '沉智']
    ]);
    const fold = (value) =>
        [...value.normalize('NFKC').toLowerCase()]
            .map((c) => forms.get(c) || c)
            .join('')
            .replace(/[·・‧.]/gu, '');

    function index(heroes) {
        const entries = heroes.map((hero) => ({
            hero,
            name: fold(hero.name),
            terms: [hero.name, ...hero.skills, aliases.get(hero.id) || ''].map(fold)
        }));
        return (query, pack) => {
            const words = fold(query).trim().split(/\s+/u).filter(Boolean);
            const matches = entries.filter(
                ({ hero, terms }) =>
                    (!pack || hero.pack === pack) &&
                    words.every((word) => terms.some((term) => term.includes(word)))
            );
            if (words.length) {
                const name = words.join('');
                const rank = (entry) => (entry.name === name ? 0 : entry.name.includes(name) ? 1 : 2);
                matches.sort((a, b) => rank(a) - rank(b));
            }
            return matches.map((entry) => entry.hero);
        };
    }

    function onCommit(input, update) {
        let composing = false;
        input.addEventListener('compositionstart', () => {
            composing = true;
        });
        input.addEventListener('compositionend', () => {
            composing = false;
            update(input.value);
        });
        input.addEventListener('input', (event) => {
            if (!composing && !event.isComposing) update(input.value);
        });
    }

    const api = { index, onCommit };
    if (typeof module === 'object') module.exports = api;
    else window.SanguoshaHeroSearch = api;
})();

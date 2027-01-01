// 風聲 card and character data. Recorded games keep their original printed IDs.
(() => {
    'use strict';
    const camps = {
        潛伏戰線: '紅方',
        軍情處: '藍方',
        打醬油: '醬油'
    };
    const campColors = {
        潛伏戰線: '紅',
        軍情處: '藍',
        打醬油: null
    };
    const sixSeatRoles = ['潛伏戰線', '潛伏戰線', '潛伏戰線', '軍情處', '軍情處', '軍情處'];
    const roles = [...sixSeatRoles, '打醬油', '打醬油'];
    const phases = ['摸牌', '佈局', '傳遞', '接收', '結算'];

    // Re-run both unbalanced cohorts when gameplay changes. Keep old snapshots for seeded replays.
    // Each row is faction victories / appearances, with independent seats excluded.
    // node tests/fengsheng-draft-sim.cjs 4000 60000 43 2000 random
    // node tests/fengsheng-draft-sim.cjs 1440 75000 43 2000 human-only
    const factionWinRate = (wins, games) => 100 * wins / games;
    const v44DraftProfile = {
        rulesVersion: 44, candidates: 8, finalists: 5,
        strength: {
            老鬼: factionWinRate(903, 1685),
            老槍: factionWinRate(715, 1652),
            閃靈: factionWinRate(840, 1748),
            黑玫瑰: factionWinRate(92, 240),
            禮服蒙面人: factionWinRate(839, 1686),
            大美女: factionWinRate(883, 1649),
            小馬哥: factionWinRate(127, 240),
            刀鋒: factionWinRate(1048, 2021),
            職業殺手: factionWinRate(1154, 1669),
            怪盜九九: factionWinRate(921, 1669),
            貝雷帽: factionWinRate(800, 1700),
            情報處長: factionWinRate(830, 1685),
            譯電員: factionWinRate(682, 1687),
            六姐: factionWinRate(860, 1733),
            致命香水: factionWinRate(794, 1702),
            老金: factionWinRate(728, 1708),
            攝影師: factionWinRate(89, 240),
            偽造師: factionWinRate(136, 240),
            線報員: factionWinRate(71, 240),
            千面人: factionWinRate(101, 240)
        }
    };
    const v45DraftProfile = {
        // 4,000 uniform all-BOT drafts from seed 60000. The killer uses a human faction
        // seat in 1,000 additional uniform drafts from seed 70000. Special weights carry over from v44.
        // Commands, step-limit exclusions and validation results are in reports/fengsheng/v45-simulation.json.
        rulesVersion: 45, candidates: 8, finalists: 5,
        strength: {
            老鬼: factionWinRate(887, 1631),
            老槍: factionWinRate(753, 1524),
            閃靈: factionWinRate(835, 1653),
            黑玫瑰: factionWinRate(756, 1645),
            禮服蒙面人: factionWinRate(772, 1607),
            大美女: factionWinRate(827, 1532),
            小馬哥: factionWinRate(864, 1610),
            刀鋒: factionWinRate(851, 1630),
            職業殺手: factionWinRate(630, 1000),
            怪盜九九: factionWinRate(873, 1576),
            貝雷帽: factionWinRate(723, 1582),
            情報處長: factionWinRate(782, 1599),
            譯電員: factionWinRate(826, 1606),
            六姐: factionWinRate(835, 1615),
            致命香水: factionWinRate(721, 1593),
            老金: factionWinRate(689, 1585),
            攝影師: factionWinRate(89, 240),
            偽造師: factionWinRate(136, 240),
            線報員: factionWinRate(71, 240),
            千面人: factionWinRate(101, 240)
        }
    };
    // Uniform v49 all-BOT deals. The five human-only roles keep their previous weights.
    // Counts and the calibration command are in reports/fengsheng/v49-simulation.json.
    const v49DraftProfile = {
        ...v45DraftProfile, rulesVersion: 49, strengthMeasuredVersion: 49,
        strength: {
            ...v45DraftProfile.strength,
            老鬼: factionWinRate(887, 1631),
            老槍: factionWinRate(768, 1524),
            閃靈: factionWinRate(805, 1655),
            黑玫瑰: factionWinRate(771, 1646),
            禮服蒙面人: factionWinRate(778, 1608),
            大美女: factionWinRate(778, 1534),
            小馬哥: factionWinRate(862, 1611),
            刀鋒: factionWinRate(829, 1630),
            怪盜九九: factionWinRate(852, 1577),
            貝雷帽: factionWinRate(690, 1583),
            情報處長: factionWinRate(789, 1599),
            譯電員: factionWinRate(857, 1607),
            六姐: factionWinRate(811, 1616),
            致命香水: factionWinRate(749, 1593),
            老金: factionWinRate(774, 1586)
        }
    };
    // v94 uniform rosters, 4,000 all-BOT games and 1,440 with a single
    // human-only pick played by the BOT. See reports/fengsheng/v94-simulation.json.
    const v94DraftProfile = {
        ...v49DraftProfile, rulesVersion: 94, strengthMeasuredVersion: 94,
        strength: {
            六姐: factionWinRate(733, 1555),
            刀鋒: factionWinRate(762, 1487),
            大美女: factionWinRate(726, 1536),
            小馬哥: factionWinRate(837, 1520),
            怪盜九九: factionWinRate(722, 1525),
            情報處長: factionWinRate(765, 1500),
            禮服蒙面人: factionWinRate(738, 1495),
            老槍: factionWinRate(745, 1518),
            老金: factionWinRate(703, 1501),
            老鬼: factionWinRate(876, 1506),
            致命香水: factionWinRate(754, 1836),
            譯電員: factionWinRate(659, 1484),
            貝雷帽: factionWinRate(970, 1854),
            閃靈: factionWinRate(1100, 1846),
            黑玫瑰: factionWinRate(910, 1837),
            偽造師: factionWinRate(171, 288),
            千面人: factionWinRate(147, 288),
            攝影師: factionWinRate(100, 288),
            線報員: factionWinRate(106, 288),
            職業殺手: factionWinRate(177, 288)
        }
    };
    // v95 uniform rosters. 職業殺手 joins the 4,000 all-BOT games. The 1,440 others
    // seat one of the four special roles. See reports/fengsheng/v95-simulation.json.
    const v95DraftProfile = {
        ...v94DraftProfile, rulesVersion: 95, strengthMeasuredVersion: 95,
        strength: {
            六姐: factionWinRate(659, 1444),
            刀鋒: factionWinRate(676, 1386),
            大美女: factionWinRate(685, 1419),
            小馬哥: factionWinRate(768, 1407),
            怪盜九九: factionWinRate(668, 1419),
            情報處長: factionWinRate(700, 1360),
            禮服蒙面人: factionWinRate(639, 1417),
            老槍: factionWinRate(695, 1411),
            老金: factionWinRate(613, 1370),
            老鬼: factionWinRate(795, 1399),
            職業殺手: factionWinRate(1022, 1719),
            致命香水: factionWinRate(775, 1707),
            譯電員: factionWinRate(633, 1408),
            貝雷帽: factionWinRate(826, 1713),
            閃靈: factionWinRate(967, 1700),
            黑玫瑰: factionWinRate(873, 1709),
            偽造師: factionWinRate(244, 360),
            千面人: factionWinRate(187, 360),
            攝影師: factionWinRate(134, 360),
            線報員: factionWinRate(145, 360)
        }
    };
    // v96 random drafts and one special pick per human-only table. See reports/fengsheng/v96-simulation.json.
    const v96DraftProfile = {
        ...v95DraftProfile, rulesVersion: 96, strengthMeasuredVersion: 96,
        strength: {
            刀鋒: factionWinRate(695, 1386),
            致命香水: factionWinRate(754, 1708),
            閃靈: factionWinRate(963, 1700),
            譯電員: factionWinRate(647, 1408),
            小馬哥: factionWinRate(785, 1407),
            貝雷帽: factionWinRate(823, 1713),
            怪盜九九: factionWinRate(659, 1420),
            老槍: factionWinRate(692, 1412),
            六姐: factionWinRate(639, 1444),
            職業殺手: factionWinRate(1033, 1720),
            情報處長: factionWinRate(689, 1360),
            黑玫瑰: factionWinRate(886, 1709),
            老金: factionWinRate(634, 1370),
            禮服蒙面人: factionWinRate(631, 1418),
            老鬼: factionWinRate(796, 1399),
            大美女: factionWinRate(671, 1420),
            攝影師: factionWinRate(123, 360),
            偽造師: factionWinRate(237, 360),
            線報員: factionWinRate(155, 360),
            千面人: factionWinRate(190, 360)
        }
    };
    // v97 random drafts and one special pick per human-only table. See reports/fengsheng/v97-simulation.json.
    const v97DraftProfile = {
        ...v96DraftProfile, rulesVersion: 97, strengthMeasuredVersion: 97,
        strength: {
            刀鋒: factionWinRate(701, 1386),
            致命香水: factionWinRate(776, 1708),
            閃靈: factionWinRate(965, 1700),
            譯電員: factionWinRate(642, 1408),
            小馬哥: factionWinRate(776, 1407),
            貝雷帽: factionWinRate(834, 1714),
            怪盜九九: factionWinRate(639, 1420),
            老槍: factionWinRate(695, 1412),
            六姐: factionWinRate(628, 1444),
            職業殺手: factionWinRate(1035, 1720),
            情報處長: factionWinRate(667, 1361),
            黑玫瑰: factionWinRate(900, 1710),
            老金: factionWinRate(647, 1370),
            禮服蒙面人: factionWinRate(643, 1419),
            老鬼: factionWinRate(792, 1400),
            大美女: factionWinRate(660, 1421),
            攝影師: factionWinRate(119, 360),
            偽造師: factionWinRate(223, 360),
            線報員: factionWinRate(153, 360),
            千面人: factionWinRate(179, 360)
        }
    };
    // v123 classic heroes over the 40,000 fixed deals of fengsheng-benchmark.cjs. The four human-only
    // heroes use one pick per table: fengsheng-draft-sim.cjs 3840 500000 123 6000 human-only.
    const v123DraftProfile = {
        ...v97DraftProfile, rulesVersion: 123, strengthMeasuredVersion: 123,
        strength: {
            刀鋒: factionWinRate(7361, 15316),
            致命香水: factionWinRate(7078, 15072),
            閃靈: factionWinRate(7421, 15106),
            譯電員: factionWinRate(7200, 15179),
            小馬哥: factionWinRate(6432, 13733),
            貝雷帽: factionWinRate(7792, 15199),
            怪盜九九: factionWinRate(6986, 15207),
            老槍: factionWinRate(7769, 15369),
            六姐: factionWinRate(7991, 15094),
            職業殺手: factionWinRate(8064, 15323),
            情報處長: factionWinRate(7212, 14973),
            黑玫瑰: factionWinRate(7278, 13630),
            老金: factionWinRate(6986, 15066),
            禮服蒙面人: factionWinRate(7012, 15179),
            老鬼: factionWinRate(7958, 15264),
            大美女: factionWinRate(6979, 15290),
            攝影師: factionWinRate(242, 960),
            偽造師: factionWinRate(478, 960),
            線報員: factionWinRate(300, 960),
            千面人: factionWinRate(503, 960)
        }
    };
    // v124 classic heroes, estimated from the all-BOT games played while the numbers below were tuned.
    // The four special heroes keep the edge they were measured to have. A neutral rating stops the
    // dealer from answering that edge with weaker partners.
    const v124DraftProfile = {
        ...v123DraftProfile, rulesVersion: 124, strengthMeasuredVersion: 124,
        strength: {
            刀鋒: 48, 致命香水: 51.3, 閃靈: 47, 譯電員: 51.1, 小馬哥: 54.3, 貝雷帽: 52.5,
            怪盜九九: 46.7, 老槍: 49.8, 六姐: 46.4, 職業殺手: 52.7, 情報處長: 53.2, 黑玫瑰: 48.7,
            老金: 53.1, 禮服蒙面人: 47.8, 老鬼: 50.4, 大美女: 47,
            攝影師: 50, 偽造師: 50, 線報員: 50, 千面人: 50
        }
    };
    // First 4,000 fixed v125 deals from fengsheng-benchmark.cjs, excluding the two independents.
    // Keep the four human-only ratings neutral, as in v124.
    const v125DraftProfile = {
        ...v124DraftProfile, rulesVersion: 125, strengthMeasuredVersion: 125,
        strength: {
            ...v124DraftProfile.strength,
            老鬼: factionWinRate(815, 1464), 老槍: factionWinRate(795, 1528),
            閃靈: factionWinRate(809, 1547), 黑玫瑰: factionWinRate(859, 1367),
            禮服蒙面人: factionWinRate(672, 1478), 大美女: factionWinRate(665, 1544),
            小馬哥: factionWinRate(583, 1375), 刀鋒: factionWinRate(694, 1487),
            職業殺手: factionWinRate(785, 1544), 怪盜九九: factionWinRate(744, 1509),
            貝雷帽: factionWinRate(701, 1557), 情報處長: factionWinRate(780, 1496),
            譯電員: factionWinRate(713, 1554), 六姐: factionWinRate(756, 1520),
            致命香水: factionWinRate(742, 1483), 老金: factionWinRate(887, 1547)
        }
    };
    // Keep the measured strengths and lineup rules used by each replay version.
    const draftProfiles = [v44DraftProfile, v45DraftProfile,
        ...[46, 47, 48].map(rulesVersion => ({ ...v45DraftProfile, rulesVersion, strengthMeasuredVersion: 45 })),
        v49DraftProfile, ...[50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93].map(rulesVersion => ({ ...v49DraftProfile, rulesVersion })),
        v94DraftProfile, v95DraftProfile, v96DraftProfile, v97DraftProfile,
        ...[98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122].map(rulesVersion => ({ ...v97DraftProfile, rulesVersion })),
        v123DraftProfile, v124DraftProfile, v125DraftProfile,
        ...[126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150].map(rulesVersion => ({ ...v125DraftProfile, rulesVersion }))];
    // Add one row per matchup. "until" is the first version in which the penalty no longer applies.
    // Add the positive cost once, in win-rate points, if either team matches.
    const draftRules = [
        { from: 44, until: 124, team: { all: ['老鬼'] }, opponent: { none: ['閃靈', '貝雷帽', '職業殺手', '刀鋒'] }, penalty: 5 },
        { from: 44, until: 124, team: { all: ['職業殺手'] }, opponent: { none: ['大美女'] }, penalty: 6 },
        { from: 44, until: 124, team: { all: ['閃靈', '致命香水', '情報處長'] }, penalty: 8 }
    ];
    function draftBalanceForVersion(version = Infinity) {
        const profile = draftProfiles.findLast(p => p.rulesVersion <= version);
        if (!profile) return null;
        const rules = draftRules.filter(({ from, until }) => version >= from && (until == null || version < until));
        return { ...profile, rules };
    }

    // v65 to v123 never dealt these two to one team. v124 limits 黑玫瑰, so the pair needs no rule of its own.
    const splitsMaRose = version => version >= 65 && version < 124;
    const maRoseTeam = team => team.includes('小馬哥') && team.includes('黑玫瑰');
    const hasMaRosePair = ({ roles, heroes }) => {
        const role = roles[heroes.indexOf('小馬哥')];
        return !!campColors[role] && role === roles[heroes.indexOf('黑玫瑰')];
    };

    const previousDescriptions = {
        鎖定: '指定一名他人。本回合情報傳到他面前時，他必須收下。',
        調虎離山: '本回合跳過目前收件人。發報者或被鎖定者免疫。',
        退回: '將密電或文本反向傳遞，或將直達退還發報者。被鎖定時無法使用。',
        截獲: '攔下他人傳出的情報，將它收進自己的情報區。',
        破譯: '私下查看情報顏色，再決定是否接收。',
        燒毀: '棄掉任一玩家面前的一張黑情報。',
        識破: '抵銷剛打出的功能牌，也可抵銷另一張識破。',
        真偽莫辨: '按存活人數翻牌並洗勻。從你起逆時針每人收一張作情報。',
        試探: '指定一名他人，依牌面條件讓他摸牌或棄牌。'
    };

    const previousTimings = {
        鎖定: '佈局階段',
        調虎離山: '情報傳遞時',
        退回: '傳到面前時',
        截獲: '他人傳遞時',
        破譯: '暗傳到面前',
        燒毀: '佈局／傳遞皆可',
        識破: '功能牌打出時',
        真偽莫辨: '發報前',
        試探: '佈局階段'
    };

    const chainDescriptions = {
        ...previousDescriptions,
        調虎離山: '跳過目前的待收人，情報繼續傳遞。發報者或被鎖定者免疫。',
        截獲: '將他人發出的待收情報移到自己面前，改由你強制收下。同時搶同一份情報時，先結算成功的牌生效。',
        識破: '抵銷上一張由別人打出的功能牌，包括【識破】。'
    };
    const chainTimings = {
        ...previousTimings,
        調虎離山: '他人宣告收件時',
        退回: '表態收件前',
        截獲: '他人宣告收件時',
        破譯: '暗牌到你面前，決定收下或拒收前',
        燒毀: '佈局或回應時',
        識破: '功能牌宣告時'
    };
    const lockedDescriptions = {
        ...chainDescriptions,
        鎖定: '用本牌直達一人，他必須收下。【截獲】可改收件人，【調包】可換情報。',
        調包: '用本牌蓋著換掉待收情報，原牌公開棄掉。每份情報限換一次。',
        截獲: '將他人發出的待收情報移到自己面前，改由你強制收下。'
    };
    const lockedTimings = {
        ...chainTimings,
        鎖定: '當作情報傳出時',
        調包: '有人宣告收件後',
        燒毀: '佈局或爭奪時'
    };
    delete lockedDescriptions.識破;
    delete lockedTimings.識破;
    const burnDescription = '將一名角色面前的一張黑情報移到棄牌堆。';
    const v13Descriptions = {
        ...lockedDescriptions,
        直達情報: '蓋著交給一人。對方若拒收，就改由你待收。',
        調虎離山: '本回合傳遞繞過原收件人，改由下一人待收。直達改回發報者。不能指定自己或發報者。',
        截獲: '別人發出的情報改由你待收。爭奪結束才進入情報區。',
        退回: '密電或文本改往反方向傳，收件人改為該方向的下一人。',
        調包: '用這張牌蓋著換掉待收情報，仍由原收件人待收。舊牌公開棄置，每份情報限換一次。',
        破譯: '只有你能查看暗牌。看完再決定收下或拒收。',
        燒毀: burnDescription + '其他人收到第三張黑情報時，也可打出此牌移除該張情報，使其以兩黑存活。',
        真偽莫辨: '按存活人數翻牌洗勻。從你起逆時針分配，每人獲得一張情報。'
    };
    const v13Timings = {
        ...lockedTimings,
        直達情報: '傳情報時',
        燒毀: '佈局、爭奪或他人瀕死求援時',
        退回: '密電或文本到面前時',
        調虎離山: '爭奪時',
        截獲: '爭奪時',
        調包: '爭奪時'
    };
    delete v13Descriptions.鎖定;
    delete v13Timings.鎖定;
    const v32Descriptions = {
        ...v13Descriptions,
        試探: '指定一名其他存活角色，私下查看他的陣營（潛伏戰線、軍情處或打醬油）。若他和你同陣營，他摸一張牌；否則他棄一張手牌。',
        燒毀: burnDescription + '自己或他人收到第三張黑情報時，也可打出此牌移除剛收到的黑情報。',
        真偽莫辨: '按存活人數翻牌洗勻。從你起逆時針每人收一張情報。結算角色技能時，這些情報視為由你傳出。'
    };
    const actionTimings = { ...v13Timings, 燒毀: '佈局、爭奪或瀕死求援時' };

    const deliveryMeta = {
        密電: { short: '暗傳 · 逆時針', desc: '面朝下逆時針輪流傳遞' },
        直達: { short: '暗傳 · 指定一人', desc: '面朝下直接指定一人接收' },
        文本: { short: '明傳 · 逆時針', desc: '面朝上公開逆時針輪流傳遞' }
    };

    const v80Descriptions = {
        ...v32Descriptions,
        試探: '指定一名其他存活角色。符合牌面陣營時由他摸牌或自選棄牌，否則無效果。只有你知道試探條件和結論。也可重鑄，棄掉此牌並摸一張牌。'
    };
    const probeDistribution = '共 20 張，全部為密電。四種類型各 5 張（紅 2、藍 2、黑 1）。';
    const v83Descriptions = { ...v80Descriptions, 試探: probeDistribution + v80Descriptions.試探 };
    const v94Descriptions = {
        ...v83Descriptions,
        真偽莫辨: '按存活人數翻牌洗勻，從你起逆時針每人收一張情報。只可發動【狙擊】，不觸發其他技能。'
    };
    const actionDescriptions = {
        ...v94Descriptions,
        真偽莫辨: '按存活人數翻牌洗勻，從你起逆時針每人收一張情報。'
    };
    const v146Descriptions = {
        ...actionDescriptions,
        調虎離山: '跳過收件人。全桌可反調虎或追加，平手不跳過。',
        退回: '讓密電或文本反向傳遞。'
    };
    const probeKinds = {
        redDraw: {
            title: '試探 · 潛伏補給',
            badge: '若為潛伏戰線 → 摸 1 張',
            tone: 'red',
            targetRole: '潛伏戰線',
            effect: 'draw',
            summary: '指定一名他人。若他是潛伏戰線，摸一張牌。'
        },
        redDiscard: {
            title: '試探 · 盤查潛伏',
            badge: '若為潛伏戰線 → 棄 1 張',
            tone: 'red',
            targetRole: '潛伏戰線',
            effect: 'discard',
            summary: '指定一名他人。若他是潛伏戰線，棄一張手牌。'
        },
        blueDraw: {
            title: '試探 · 軍情補給',
            badge: '若為軍情處 → 摸 1 張',
            tone: 'blue',
            targetRole: '軍情處',
            effect: 'draw',
            summary: '指定一名他人。若他是軍情處，摸一張牌。'
        },
        blueDiscard: {
            title: '試探 · 盤查軍情',
            badge: '若為軍情處 → 棄 1 張',
            tone: 'blue',
            targetRole: '軍情處',
            effect: 'discard',
            summary: '指定一名他人。若他是軍情處，棄一張手牌。'
        }
    };

    const rawDeck = [];
    function addCards(name, delivery, color, count, probe = null) {
        for (let n = 0; n < count; n++) rawDeck.push({ name, delivery, color, probe });
    }

    // 鎖定 ×12（直達：3紅、3藍、6黑）
    addCards('鎖定', '直達', '紅', 3);
    addCards('鎖定', '直達', '藍', 3);
    addCards('鎖定', '直達', '黑', 6);

    // 調虎離山 ×6（文本：2紅、2藍、2黑）
    addCards('調虎離山', '文本', '紅', 2);
    addCards('調虎離山', '文本', '藍', 2);
    addCards('調虎離山', '文本', '黑', 2);

    // 退回 ×8（文本：3紅、3藍、2黑）
    addCards('退回', '文本', '紅', 3);
    addCards('退回', '文本', '藍', 3);
    addCards('退回', '文本', '黑', 2);

    // 截獲 ×8（密電：1紅、1藍、6黑）
    addCards('截獲', '密電', '紅', 1);
    addCards('截獲', '密電', '藍', 1);
    addCards('截獲', '密電', '黑', 6);

    // 破譯 ×6（密電：2紅、2藍、2黑）
    addCards('破譯', '密電', '紅', 2);
    addCards('破譯', '密電', '藍', 2);
    addCards('破譯', '密電', '黑', 2);

    // 燒毀 ×6（直達：2紅、2藍、2黑）
    addCards('燒毀', '直達', '紅', 2);
    addCards('燒毀', '直達', '藍', 2);
    addCards('燒毀', '直達', '黑', 2);

    // 識破 ×14（直達：5紅、5藍、4黑）
    addCards('識破', '直達', '紅', 5);
    addCards('識破', '直達', '藍', 5);
    addCards('識破', '直達', '黑', 4);

    // 真偽莫辨 ×3（文本：1紅、1藍、1黑）
    addCards('真偽莫辨', '文本', '紅', 1);
    addCards('真偽莫辨', '文本', '藍', 1);
    addCards('真偽莫辨', '文本', '黑', 1);

    const standardCards = rawDeck.slice();
    // Five-seat recordings refer to these 18 probes by their original numeric IDs.
    addCards('試探', '密電', '紅', 2, 'redDraw');
    addCards('試探', '密電', '紅', 2, 'blueDiscard');
    addCards('試探', '密電', '紅', 2, 'redDiscard');
    addCards('試探', '密電', '藍', 2, 'blueDraw');
    addCards('試探', '密電', '藍', 2, 'redDiscard');
    addCards('試探', '密電', '藍', 2, 'blueDiscard');
    addCards('試探', '密電', '黑', 1, 'redDraw');
    addCards('試探', '密電', '黑', 1, 'blueDraw');
    addCards('試探', '密電', '黑', 2, 'redDiscard');
    addCards('試探', '密電', '黑', 2, 'blueDiscard');

    const printDeck = (deck, timings, descriptions) => deck.map((c, id) => ({
        id,
        name: c.name,
        delivery: c.delivery,
        deliveryShort: deliveryMeta[c.delivery].short,
        color: c.color,
        ...(c.locksOnSend ? { locksOnSend: true, deliveryShort: '暗傳 · 鎖定必收' } : {}),
        probe: c.probe,
        probeTitle: c.probe ? probeKinds[c.probe].title : null,
        probeBadge: c.probe ? probeKinds[c.probe].badge : null,
        probeTone: c.probe ? probeKinds[c.probe].tone : null,
        timing: timings[c.name],
        shortRule: c.probe ? probeKinds[c.probe].summary : descriptions[c.name]
    }));
    const probes = ['紅', '藍', '黑'].flatMap((color) =>
        Object.keys(probeKinds).map((probe) => ({ name: '試探', delivery: '密電', color, probe }))
    );
    const sixSeatDeck = standardCards.concat(probes);
    const swapDeck = sixSeatDeck.map((c) => c.name === '識破' ? { ...c, name: '調包' } : c);
    const lockedCards = printDeck(swapDeck.map((c) => c.name === '鎖定' ? { ...c, locksOnSend: true } : c), lockedTimings, lockedDescriptions);
    const publicProbeCards = printDeck(swapDeck.map((c) => c.name === '鎖定' ? { ...c, name: '直達情報' } : c), v13Timings, v13Descriptions);
    for (const c of publicProbeCards) {
        if (!c.probe) continue;
        const spec = probeKinds[c.probe];
        c.shortRule = '試探一人的陣營。若是' + spec.targetRole + '，由他' +
            (spec.effect === 'draw' ? '摸一張牌' : '棄一張手牌') + '。';
    }
    const v13Cards = publicProbeCards.map((c) => c.probe ? { ...c, shortRule: '私下' + c.shortRule } : c);
    const v21Cards = v13Cards.map((c) => c.probe ? c : { ...c, timing: actionTimings[c.name], shortRule: v83Descriptions[c.name] });
    const v31Cards = v21Cards.filter((c) => c.name !== '破譯');
    const chainCards = printDeck(sixSeatDeck, chainTimings, chainDescriptions);
    const beforeRescueCards = publicProbeCards.map((c) => c.name === '燒毀' ? { ...c, timing: lockedTimings.燒毀, shortRule: burnDescription } : c);
    const previousCards = printDeck(sixSeatDeck, previousTimings, previousDescriptions);
    const fiveSeatCards = printDeck(rawDeck, previousTimings, previousDescriptions);
    function cardsForVersion(version = Infinity) {
        if (version < 3) return fiveSeatCards;
        if (version === 3) return previousCards;
        if (version === 4) return chainCards;
        if (version === 7) return beforeRescueCards;
        if (version === 8) return publicProbeCards;
        if (version < 7) return lockedCards;
        return version < 14 ? v13Cards : version < 22 ? v21Cards : version < 32 ? v31Cards :
            version < 43 ? v32Cards : version < 49 ? v43Cards : version < 73 ? v49Cards : version === 73 ? v73Cards :
            version < 80 ? v74Cards : version < 83 ? v80Cards : version < 94 ? v83Cards : version < 100 ? v94Cards :
            version === 100 ? v100Cards : version < 107 ? v101Cards :
            version >= 146 ? v146Cards : version >= 140 ? v140Cards : version >= 138 ? v138Cards : version >= 136 ? v136Cards : version >= 135 ? v135Cards : version >= 134 ? v134Cards : version >= 133 ? v133Cards :
            version >= 132 ? v132Cards : version >= 128 ? v128Cards :
            version >= 124 && version < 126 ? v124Cards : v107Cards;
    }

    // Card faces are indexed by stable ID, including retired cards and skill intel.
    const intelFaces = v21Cards.slice();
    const bladeFaces = new Map();
    function addBladeFaces(faces, c) {
        const byColor = {};
        for (const color of ['紅', '藍']) {
            const id = faces.length;
            byColor[color] = id;
            faces.push({ ...c, id, printedId: c.id, color, delivery: '直達', deliveryShort: '亮劍 · 己方情報',
                ...(c.probe ? { probe: null, probeTitle: null, probeBadge: null, probeTone: null } : {}),
                timing: '亮劍直達', shortRule: '由【' + c.name + '】轉為刀鋒所屬陣營的情報。回到手牌或棄牌堆時恢復原牌。' });
        }
        bladeFaces.set(c.id, byColor);
    }
    v21Cards.filter((c) => c.name === '退回').forEach(c => addBladeFaces(intelFaces, c));
    // A seat can hold at most three black intel before death or rescue.
    function addBlackMarkers(skill, hero, faces = intelFaces, properties = {}) {
        return roles.map(() => Array.from({ length: 3 }, () => {
            const id = faces.length;
            faces.push({ id, marker: true, color: '黑', name: skill, delivery: '置入', deliveryShort: '技能情報',
                timing: hero + '的技能', shortRule: '直接置入的黑情報，可被燒毀。', ...properties });
            return id;
        }));
    }
    const blackMarkers = addBlackMarkers('英雄本色', '小馬哥');
    const sixSeatFaces = intelFaces.slice(0, blackMarkers[sixSeatRoles.length][0]);
    const v13IntelFaces = v13Cards.concat(sixSeatFaces.slice(v21Cards.length));
    const v15IntelFaces = intelFaces.slice();
    v21Cards.filter((c) => c.name === '試探').forEach(c => addBladeFaces(intelFaces, c));
    const killMarkers = addBlackMarkers('擊殺', '職業殺手');
    const v27Faces = intelFaces.map(c => c.marker && c.name === '擊殺' ? {
        ...c, protectedIntel: true, shortRule: '這張黑情報無法移除。置入時略過收黑技能與求援。'
    } : c);
    const killRemovalRule = '只有大美女的【愛情】能燒毀這張情報。';
    const v31Faces = v27Faces.map(c => c.protectedIntel ? {
        ...c, removableBy: '愛情', shortRule: killRemovalRule + '置入時略過收黑技能與求援。'
    } : c);

    const v32Faces = v31Faces.map(c => c.probe ? {
        ...c, probe: null, probeTitle: null, probeBadge: null, probeTone: null, shortRule: v32Descriptions.試探
    } : c);
    const v32Cards = v31Cards.map(c => v32Faces[c.id]);
    const v43Cards = v32Cards.filter(c => c.name !== '燒毀');
    const v49Faces = v32Faces.slice();
    for (const c of v43Cards.filter(c => c.color === '黑')) {
        const id = v49Faces.length;
        v49Faces[c.id] = { ...c, roseId: id };
        v49Faces.push({ ...c, id, printedId: c.id, placedBy: '血染玫瑰', delivery: '置入', deliveryShort: '血染玫瑰 · 置入',
            protectedIntel: true, removableBy: '愛情', timing: '黑玫瑰的技能',
            shortRule: '由【血染玫瑰】置入。只有【愛情】能燒毀，置入與因此陣亡時均略過收黑技能。' });
    }
    const v49Cards = v43Cards.map(c => v49Faces[c.id]);
    // Retire copies without renumbering any card or skill face used by replays.
    function deckWithCounts(deck, name, perColor) {
        const retired = new Set(['紅', '藍', '黑'].flatMap(color =>
            deck.filter(c => c.name === name && c.color === color).slice(perColor[color])));
        return deck.filter(c => !retired.has(c));
    }
    const withoutZhenwei = v49Cards.filter(c => c.name !== '真偽莫辨');
    const v73Cards = deckWithCounts(withoutZhenwei, '調包', { 紅: 3, 藍: 3, 黑: 4 });
    const v74Cards = deckWithCounts(withoutZhenwei, '調包', { 紅: 4, 藍: 4, 黑: 4 });
    const roseRemovalRule = '【愛情】可燒毀玫瑰黑情報。小馬哥、怪盜九九、禮服蒙面人若持有玫瑰黑，每到自己摸牌前計一次，每兩次自動燒一張。';
    const v53Faces = v49Faces.map(c => c.placedBy === '血染玫瑰' ? { ...c,
        shortRule: roseRemovalRule + '置入與因此陣亡時均略過收黑技能。' } : c);
    const v59Faces = v53Faces.slice();
    const roseMarkers = addBlackMarkers('血染玫瑰', '黑玫瑰', v59Faces, {
        placedBy: '血染玫瑰', deliveryShort: '血染玫瑰 · 置入', protectedIntel: true, removableBy: '愛情',
        shortRule: roseRemovalRule + '置入與因此陣亡時均略過收黑技能。'
    });
    const v77Faces = v59Faces.map(c => c.protectedIntel ? { ...c,
        shortRule: (c.placedBy === '血染玫瑰' ? roseRemovalRule : killRemovalRule) +
            '置入時略過狙擊和收黑技能。若有人因此陣亡，仍會觸發【悼亡】。' } : c);

    // Restore only the printed conditions. Keep modern IDs, skill faces and copy links.
    const v80Faces = v77Faces.map(c => {
        const probe = v31Faces[c.id]?.probe;
        if (!probe) return c;
        const { title, badge, tone, targetRole, effect } = probeKinds[probe];
        return { ...c, probe, probeTitle: title, probeBadge: badge, probeTone: tone,
            shortRule: '若目標是' + targetRole + '，由他' + (effect === 'draw' ? '摸一張牌' : '自選棄一張手牌') + '。' };
    });
    const v80Cards = v74Cards.map(c => v80Faces[c.id]);

    // Append real printed cards after all historical faces. A fresh deck or a
    // 復寫 copy must be able to restore each new probe from either 亮劍 color.
    const v83Faces = v80Faces.slice();
    const extraProbes = v80Cards.filter(c => c.probe && c.color !== '黑')
        .map((c, i) => ({ ...c, id: v83Faces.length + i }));
    v83Faces.push(...extraProbes);
    for (const c of extraProbes) addBladeFaces(v83Faces, c);
    const v83Cards = v80Cards.concat(extraProbes);
    const v89Faces = v83Faces.map(c => c.protectedIntel ? { ...c, sniperCost: 2,
        shortRule: '可用一次【愛情】或兩次【狙擊】燒毀。' +
            (c.placedBy === '血染玫瑰' ? '小馬哥、怪盜九九和禮服蒙面人每兩次摸牌階段可自動燒毀一張玫瑰黑。' : '') +
            '不觸發收黑技能。若因此陣亡，仍會觸發【悼亡】。' } : c);

    // Restore the original three printed cards without enabling their skill faces in the deck.
    const v94Faces = v89Faces.map(c => c.name === '真偽莫辨' && c.printedId == null ?
        { ...c, shortRule: v94Descriptions.真偽莫辨 } : c);
    const v94Cards = v83Cards.concat(v94Faces.filter(c => c.name === '真偽莫辨' && c.printedId == null))
        .sort((a, b) => a.id - b.id);

    // From v95 擊殺 and 血染玫瑰 add the same kind of intel. Both marker ranges keep their IDs.
    const advancedBlack = '黑情報（進階）';
    const advancedTag = '進階';
    const advancedBurnRule = '小馬哥、怪盜九九和禮服蒙面人每兩次摸牌前，自動燒毀一張' + advancedBlack + '。';
    const advancedBlackRule = '【愛情】一次、【狙擊】兩次可燒毀，【偷天】不能燒毀。' + advancedBurnRule +
        '不觸發收黑技能。若因此陣亡，仍會觸發【悼亡】。';
    const v95Faces = v94Faces.map(c => {
        if (!c.marker || !c.protectedIntel) return c;
        const { placedBy, ...face } = c;
        // The short tag labels this kind in counts and lists.
        return { ...face, name: advancedBlack, advanced: advancedTag, deliveryShort: '技能情報',
            timing: '【擊殺】或【血染玫瑰】新增', shortRule: advancedBlackRule };
    });
    const advancedRemoval = '可用一次【愛情】、兩次【狙擊】或【餘香】燒毀，【偷天】不能燒毀。' + advancedBurnRule;
    const v97AdvancedRule = advancedRemoval + '不觸發收黑技能。若因此陣亡，仍會觸發陣亡技能。';
    const v97Faces = v95Faces.map(c => c.advanced ? { ...c, shortRule: v97AdvancedRule } : c);
    // Use the printed card's rose face so a burn discards that exact card, including copies.
    const v98Faces = v97Faces.map(c => c.placedBy === '血染玫瑰' && c.printedId != null ? {
        ...c, name: advancedBlack, advanced: advancedTag, shortRule: v97AdvancedRule
    } : c);
    const v99Faces = v98Faces.map(c => c.marker && c.advanced ? { ...c, timing: '【血染玫瑰】新增' } : c);

    // Give the fifth black 調包 its own printed ID and paired face without shifting replay IDs.
    const blackSwap = v94Cards.find(c => c.name === '調包' && c.color === '黑');
    const extraSwap = { ...blackSwap, id: v99Faces.length, roseId: v99Faces.length + 1 };
    const v100Faces = v99Faces.concat(extraSwap,
        { ...v99Faces[blackSwap.roseId], id: extraSwap.roseId, printedId: extraSwap.id });
    const v100Cards = deckWithCounts(v94Cards.concat(extraSwap), '調包', { 紅: 3, 藍: 3, 黑: 5 });

    // Restore the fourth red and blue swaps. Only the two true 真偽莫辨 remain in play.
    const v101Faces = v100Faces.map(c => c.name === '真偽莫辨' && c.printedId == null ?
        { ...c, shortRule: actionDescriptions.真偽莫辨 } : c);
    const v102Faces = v101Faces.map(c => c.advanced ? { ...c, shortRule: advancedRemoval +
        '可觸發【不屈】。陣亡技能照常結算。' } : c);
    const v101Cards = v94Cards.concat(extraSwap).filter(c => c.name !== '真偽莫辨' || c.color !== '黑')
        .map(c => v101Faces[c.id]);

    // Restore the black 真偽莫辨 at its original ID. Append the sixth black swap
    // and its paired face after all IDs used by older replays.
    const sixthSwap = { ...blackSwap, id: v102Faces.length, roseId: v102Faces.length + 1 };
    const v107Faces = v102Faces.concat(sixthSwap,
        { ...v102Faces[blackSwap.roseId], id: sixthSwap.roseId, printedId: sixthSwap.id });
    const v110Faces = v107Faces.map(c => c.advanced ? { ...c, shortRule: '收黑與陣亡技能照常發動。' + advancedRemoval } : c);
    const killAdditionRule = '追加不算收黑，閃靈仍可用【狙擊】燒毀。陣亡技能照常發動。';
    const v116AdvancedRemoval = '可用一次【愛情】或兩次【狙擊】燒毀。【餘香】和【偷天】不能燒毀。';
    const v116Faces = v110Faces.map(c => c.advanced ? { ...c,
        shortRule: '收黑與陣亡技能照常發動。' + v116AdvancedRemoval + advancedBurnRule } : c);
    // Reuse the original marker IDs. The new marker is an ordinary black after placement.
    for (const id of killMarkers.flat()) {
        v116Faces[id] = { ...intelFaces[id], sniperOnly: true,
            shortRule: killAdditionRule + '之後視為普通黑情報。' };
    }
    const v107Cards = v94Cards.concat(extraSwap, sixthSwap).filter(c => c.name !== '真偽莫辨' || c.color === '黑')
        .map(c => v107Faces[c.id]);
    // Only v124 and v125 use five red, four black and five blue swaps.
    const v124Cards = v107Cards.filter(c => c.name !== '調包').concat(v43Cards.filter(c => c.name === '調包').map(c => v107Faces[c.id]))
        .sort((a, b) => a.id - b.id);

    // Keep the previous card IDs intact, including the first copy ID in older replays.
    const seventhSwap = { ...blackSwap, id: v116Faces.length, roseId: v116Faces.length + 1 };
    const v128Faces = v116Faces.concat(seventhSwap,
        { ...v116Faces[blackSwap.roseId], id: seventhSwap.roseId, printedId: seventhSwap.id });
    const v128Cards = v107Cards.concat(seventhSwap);

    // Replace one red and one blue 調包 with black. Keep the retired IDs for
    // older games and pair each new printed card with its own 血染玫瑰 face.
    const v132Faces = v128Faces.slice();
    const v132Cards = deckWithCounts(v128Cards, '調包', { 紅: 3, 藍: 3, 黑: 7 });
    for (let i = 0; i < 2; i++) {
        const id = v132Faces.length;
        const swap = { ...blackSwap, id, roseId: id + 1 };
        v132Faces.push(swap, { ...v128Faces[blackSwap.roseId], id: swap.roseId, printedId: id });
        v132Cards.push(swap);
    }

    const zhenweiBlocksCounter = version => version >= 133 && version < 136;
    const v133Descriptions = {
        ...actionDescriptions,
        真偽莫辨: actionDescriptions.真偽莫辨 + '分到的黑情報不觸發【英雄本色】反擊。'
    };
    const v133Faces = v132Faces.map(c => c.name === '真偽莫辨' && c.printedId == null ?
        { ...c, shortRule: v133Descriptions.真偽莫辨 } : c);
    const v133Cards = v132Cards.map(c => v133Faces[c.id]);

    // Both editions keep the direct cards first in the shuffle input. Reuse the
    // original black IDs and their rose faces, adding IDs only for new true cards.
    const v134Faces = v133Faces.slice();
    const directs = v133Cards.filter(c => c.name === '直達情報');
    for (const color of ['紅', '紅', '藍', '藍']) {
        const card = { ...directs.find(c => c.color === color), id: v134Faces.length };
        v134Faces.push(card);
        directs.push(card);
    }
    const expandedDeck = directs.concat(v133Cards.filter(c => c.name !== '直達情報'));
    const v134Cards = deckWithCounts(expandedDeck, '直達情報', { 紅: 5, 黑: 2, 藍: 5 });
    const v135Cards = deckWithCounts(expandedDeck, '直達情報', { 紅: 4, 黑: 3, 藍: 4 });

    // Restore the earlier 真偽莫辨 text without changing v135's deal or any card ID.
    const v136Faces = v134Faces.map(c => c.name === '真偽莫辨' && c.printedId == null ? v132Faces[c.id] : c);
    const v136Cards = v135Cards.map(c => v136Faces[c.id]);
    const v138Cards = deckWithCounts(expandedDeck, '直達情報', { 紅: 5, 黑: 3, 藍: 5 }).map(c => v136Faces[c.id]);

    // A third 調虎離山 of each color. Keep all old IDs, including the original rose faces.
    const v140Faces = v136Faces.slice();
    const v140Cards = v138Cards.slice();
    for (const color of ['紅', '藍', '黑']) {
        const source = v138Cards.find(c => c.name === '調虎離山' && c.color === color);
        const card = { ...source, id: v140Faces.length };
        v140Cards.push(card);
        v140Faces.push(card);
        if (source.roseId != null) {
            card.roseId = v140Faces.length;
            v140Faces.push({ ...v136Faces[source.roseId], id: card.roseId, printedId: card.id });
        }
    }

    const v146Faces = v140Faces.map(c => {
        if (c.printedId != null) return c;
        if (c.name === '退回') return { ...c, delivery: '密電', deliveryShort: deliveryMeta.密電.short, shortRule: v146Descriptions.退回 };
        if (c.name === '調虎離山') return { ...c, shortRule: v146Descriptions.調虎離山 };
        return c;
    });
    const v146Cards = v140Cards.map(c => v146Faces[c.id]);
    for (const color of ['紅', '藍']) {
        const source = v146Cards.find(c => c.name === '調虎離山' && c.color === color);
        for (let n = 0; n < 3; n++) {
            const card = { ...source, id: v146Faces.length };
            v146Cards.push(card);
            v146Faces.push(card);
        }
    }

    // A copy has its own printed ID. Its 亮劍 and 血染玫瑰 faces all revert to that one card.
    function appendIntelCopy(faces, originalId) {
        const original = faces[originalId];
        const printed = faces[original.printedId ?? originalId];
        const copy = { ...printed, id: faces.length, originalFace: printed.id };
        faces.push(copy);
        const transforms = bladeFaces.get(printed.id);
        if (transforms) {
            copy.bladeIds = {};
            for (const [color, faceId] of Object.entries(transforms)) {
                copy.bladeIds[color] = faces.length;
                faces.push({ ...faces[faceId], id: faces.length, printedId: copy.id, originalFace: faceId });
            }
        }
        if (printed.roseId != null) {
            copy.roseId = faces.length;
            faces.push({ ...faces[printed.roseId], id: faces.length, printedId: copy.id, originalFace: printed.roseId });
            if (original.placedBy === '血染玫瑰') return copy.roseId;
        }
        return original.printedId == null ? copy.id : copy.bladeIds?.[original.color] ?? copy.id;
    }

    // [名稱, 分類, 性別('女'|'男'), 是否起始潛伏蓋伏, 技能陣列]
    const agentRows = [
        ['老鬼', '潛伏特工', '女', true, ['就計', '城府', '遺志']],
        ['老槍', '潛伏特工', '男', true, ['就計', '合謀']],
        ['閃靈', '潛伏特工', '女', true, ['狙擊']],
        ['黑玫瑰', '潛伏特工', '女', true, ['血染玫瑰']],
        ['禮服蒙面人', '公開特工', '男', false, ['英雄', '救美']],
        ['大美女', '公開特工', '女', false, ['精明', '愛情']],
        ['小馬哥', '公開特工', '男', false, ['英雄本色']],
        ['刀鋒', '公開特工', '男', false, ['亮劍', '嗜血']],
        ['職業殺手', '公開特工', '男', false, ['預謀', '連擊']],
        ['怪盜九九', '公開特工', '男', false, ['陰謀', '陽謀']],
        ['貝雷帽', '公開特工', '男', false, ['換日', '偷天']],
        ['情報處長', '公開特工', '男', false, ['隔牆有耳', '調度']],
        ['譯電員', '潛伏特工', '女', true, ['速譯', '洞悉']],
        ['六姐', '公開特工', '女', false, ['拷問', '搜取']],
        ['致命香水', '公開特工', '女', false, ['攻守兼備']],
        ['老金', '潛伏特工', '男', true, ['棄卒保帥']]
    ];

    const previousSkills = {
        就計: '潛伏技。當你成為【鎖定】或【試探】的目標時，可亮出角色牌並摸兩張牌。',
        城府: '亮出後生效。當你成為【試探】目標時，可無視陣營限制，改為摸一張牌或略過。',
        遺志: '陣亡時，可將至多兩張手牌直接置入一名存活角色的情報區。',
        合謀: '出牌階段限一次（須已亮出）。可將一張黑色手牌置入自己情報區並重新蓋回潛伏，然後令任一存活角色摸兩張牌。',
        狙擊: '潛伏技。出牌階段或情報傳遞期間可亮出角色牌，燒毀一名其他角色面前至多兩張情報（不限顏色）。',
        血染玫瑰: '潛伏技。出牌階段可亮出角色牌並指定一名其他角色。翻開牌庫頂一張牌作判定，然後放回牌庫頂。判定為黑色時，可將自己手牌中至多三張黑情報置入目標面前。判定為紅色或藍色時，至多置入一張。',
        英雄: '每當你獲得黑情報並存活時，可摸兩張牌。',
        救美: '限定技。當一名女性角色獲得第 3 張黑情報即將陣亡時，可燒毀她面前兩張黑情報使她存活。',
        精明: '你的摸牌階段改為摸三張牌。',
        愛情: '限定技。出牌階段可燒毀場上任一角色面前的一張黑情報。',
        英雄本色: '當你獲得其他角色傳出的黑情報並存活時，可摸一張牌，並可將一張黑色手牌置入一名其他角色的情報區。',
        亮劍: '出牌階段，你手牌中的【試探】與【退回】可當作【鎖定】使用。',
        嗜血: '當其他角色陣亡時，你摸四張牌，並可將一張手牌交給一名其他存活角色。',
        預謀: '出牌階段，你手牌中的【識破】可當作【鎖定】使用。',
        連擊: '當其他角色接收你傳出的黑情報並存活時，你可從手牌再置入一張黑情報於其面前。',
        陰謀: '當其他角色接收你傳出的黑情報時，你可抽取任一其他角色的一張手牌。',
        陽謀: '當你接收其他角色傳出的黑情報並存活時，你可抽取任一其他角色的一張手牌。',
        換日: '出牌階段限一次，你可將一張黑色手牌當作【鎖定】使用。',
        偷天: '當其他角色接收你傳出的黑情報時，你可將其面前一張真情報收入任一存活角色的手牌。',
        隔牆有耳: '每當場上有【試探】結算後，你可摸一張牌，然後棄置一張手牌或燒毀自己面前一張真情報。',
        調度: '出牌階段限一次，你可將一張手牌交給一名其他存活角色，然後自己摸一張牌。',
        速譯: '潛伏技。當面朝下的情報傳到你面前時，可亮出角色牌：摸一張牌並檢視該情報真偽。',
        洞悉: '當場上有【破譯】結算後，若你的角色牌處於亮出狀態，可重新蓋回潛伏狀態。',
        拷問: '當你使用的【試探】結算後，若目標仍有手牌，你可隨機抽取其一張手牌。',
        搜取: '當其他角色陣亡時，你可摸一張牌並獲得其棄置的一張手牌（若無則改摸兩張牌）。',
        攻守兼備: '當你使用的【鎖定】或【調虎離山】結算後，可摸兩張牌，再將一張手牌放回牌庫頂。',
        棄卒保帥: '潛伏技。當你使用的功能牌被【識破】抵銷時，可亮出角色牌：摸五張牌，再將兩張手牌放回牌庫頂。'
    };

    const secretMissions = {
        老鬼: '陣亡時手牌中有 3 張以上紅情報牌，或存活且面前集齊 4 張以上紅藍情報。',
        老槍: '面前集齊 3 張以上紅情報。',
        閃靈: '潛伏戰線（紅方）兩名成員皆陣亡，或面前集齊紅、藍情報各 2 張。',
        黑玫瑰: '場上累計有 2 名以上其他角色陣亡。',
        禮服蒙面人: '一名女性角色達成陣營勝利時由你獲勝（若場上無其他女性，則存活至 2 人陣亡）。',
        大美女: '一名男性角色達成陣營勝利時，若你存活且面前黑情報不超過 1 張則由你獲勝。',
        小馬哥: '場上至少有一名潛伏戰線與一名軍情處成員陣亡。',
        刀鋒: '至少有一名潛伏戰線與一名軍情處陣亡，或由你傳出的黑情報淘汰一名其他角色。',
        職業殺手: '由你傳出或放置的黑情報使一名其他角色陣亡。',
        怪盜九九: '手牌數達到 8 張以上。',
        貝雷帽: '手牌中同時擁有至少 2 張紅情報牌與 2 張藍情報牌（且手牌共 5 張以上）。',
        情報處長: '面前集齊 3 張以上藍情報，或紅藍情報合計 4 張以上。',
        譯電員: '面前集齊 3 張以上藍情報。',
        六姐: '面前累積獲得 5 張以上情報（含紅、藍、黑，且黑情報未滿 3 張）。',
        致命香水: '面前同時擁有紅、藍、黑情報各至少 1 張，且總情報數達 4 張以上。',
        老金: '發動【棄卒保帥】後存活且面前紅藍情報達 2 張以上，或集齊紅、藍情報各 2 張。'
    };

    const soloMissions = {
        ...secretMissions,
        閃靈: '潛伏戰線（紅方）全員陣亡，或面前集齊紅、藍情報各 2 張。',
        職業殺手: '由你淘汰一名其他角色，包含使用【擊殺】。',
        禮服蒙面人: '自己存活，且場上累計有 2 名以上其他角色陣亡。',
        大美女: '面前紅藍情報合計至少 3 張，兩色各至少 1 張，且黑情報不超過 1 張。',
        老金: '發動【棄卒保帥】後存活且面前紅、藍情報各至少 1 張，或集齊紅、藍情報各 2 張。',
        六姐: '面前至少 5 張情報，紅、藍、黑各至少 1 張，且黑情報未滿 3 張。',
        怪盜九九: '面前紅藍情報合計至少 4 張。'
    };

    // From v123 every independent has the same goal. Any mix of red and blue counts.
    const soyIntelGoal = 5;
    const roseEnergyCost = 8;
    const usesMixedIntelMission = (hero, version) =>
        version >= 84 && ['老槍', '譯電員', '情報處長'].includes(hero);

    // The description belongs to a possible role, never to the actual deal.
    function missionForHero(hero, version) {
        if (version < 3) return secretMissions[hero];
        if (version >= 82 && canDraftHero(byName[hero], { ai: true, role: '打醬油' }, version)) {
            if (version >= 123) return '面前紅、藍情報合計至少 ' + soyIntelGoal + ' 張。';
            if (usesMixedIntelMission(hero, version)) return '面前紅藍情報合計至少 3 張，兩色各至少 1 張。';
            if (version >= 84 && hero === '老鬼')
                return '陣亡時手牌中紅藍情報合計至少 3 張，兩色各至少 1 張，或存活且面前紅藍情報合計至少 4 張。';
            return soloMissions[hero];
        }
    }

    const previousAgents = agentRows.map(([name, pack, gender, stealth, skillNames], i) => ({
        name,
        pack,
        gender,
        female: gender === '女',
        stealth,
        skills: skillNames,
        i
    }));
    const v11Agents = previousAgents.map((a) => a.name === '職業殺手' ? { ...a, skills: ['連擊'] } : a);
    const revisedSkills = { 老鬼: ['鬼手'], 老槍: ['合謀'], 禮服蒙面人: ['英雄'], 刀鋒: ['亮劍'], 貝雷帽: ['偷天'], 譯電員: ['速譯'] };
    const v12Agents = v11Agents.map((a) => ({ ...a, skills: revisedSkills[a.name] || a.skills,
        ...(a.name === '譯電員' ? { stealth: false, pack: '公開特工' } : {}) }));
    const newSkills = { 老鬼: ['鬼手', '城府'], 職業殺手: ['擊殺'], 六姐: ['拷問'] };
    const v16Agents = v12Agents.map((a) => newSkills[a.name] ? { ...a, skills: newSkills[a.name] } : a);
    const v26Agents = v16Agents.map((a) => a.name === '禮服蒙面人' ? { ...a, skills: ['英雄', '悼亡'] } : a);
    const v32Agents = v26Agents.map(a => a.name === '六姐' ? { ...a, skills: ['拷問', '探底'] } : a);
    const specialAgents = [
        ['攝影師', '女', '復寫'],
        ['偽造師', '男', '以假亂真'],
        ['線報員', '男', '捷報'],
        ['千面人', '女', '易容']
    ].map(([name, gender, skill], index) => ({
        name, gender, female: gender === '女', pack: '特殊角色', special: true, stealth: false,
        skills: [skill], i: v32Agents.length + index
    }));
    const v37Agents = [...v32Agents, ...specialAgents];
    const v55Agents = v37Agents.map(a => a.name === '刀鋒' ? { ...a, skills: [...a.skills, '密令'] } : a);
    const v58Agents = v55Agents.map(a => a.name === '致命香水' ? { ...a, skills: [...a.skills, '調香'] } : a);
    const v60Agents = v58Agents.map(a => a.name === '六姐' ? { ...a, skills: ['拷問'] } : a);
    const v61Agents = v60Agents.map(a => a.name === '六姐' ? { ...a, skills: ['探底', '拷問'] } : a);
    const v88Agents = v61Agents.map(a => {
        if (a.name === '貝雷帽') return { ...a, skills: ['妙手', '偷天'] };
        if (a.name === '刀鋒') return { ...a, skills: [...a.skills, '精明'] };
        return a;
    });
    const v95Agents = v88Agents.map(a => a.name === '老鬼' ? { ...a, skills: ['鬼手'] } : a);
    const v97Agents = v95Agents.map(a => a.name === '致命香水' ? { ...a, skills: [...a.skills, '餘香'] } : a);
    const withMaSkill = skill => v97Agents.map(a => a.name === '小馬哥' ? { ...a, skills: [...a.skills, skill] } : a);
    const v101Agents = withMaSkill('義氣');
    const v102Agents = withMaSkill('不屈');
    const v107Agents = v102Agents.map(a => a.name === '六姐' ? { ...a, skills: ['搜取', '拷問'] } : a);
    const v110Agents = v107Agents.map(a => a.name === '譯電員' ? { ...a, skills: ['速譯', '傳譯'] } : a);
    // v125 restores the v116 skills. Later changes such as v127's 黑玫瑰
    // use the match version on top of that base.
    const classicSkillVersion = (version = Infinity) => version >= 125 ? 116 : version;
    const bySkillVersion = lookup => (version = Infinity) => lookup(classicSkillVersion(version), version);
    const roseUsesHand = (version = Infinity) => version === 98 || version >= 127;
    // v124 keeps one short theme per classic hero.
    const v124SkillLists = { 刀鋒: ['亮劍', '密令'], 大美女: ['愛情'], 譯電員: ['速譯'], 六姐: ['拷問'], 致命香水: ['攻守兼備'] };
    const v124Agents = v110Agents.map(a => v124SkillLists[a.name] ? { ...a, skills: v124SkillLists[a.name] } : a);
    const v127Agents = v110Agents.map(a => a.name === '黑玫瑰' ? { ...a, skills: ['血染玫瑰', '精明'] } : a);
    const v129Agents = v127Agents.map(a => a.name === '譯電員' ? { ...a, skills: ['速譯'] } : a);
    const v136Agents = v129Agents.map(a => a.name === '小馬哥' ? { ...a, skills: ['英雄本色'] } : a);
    const previousHeroes = Object.fromEntries(previousAgents.map((a) => [a.name, a]));
    const v11Heroes = Object.fromEntries(v11Agents.map((a) => [a.name, a]));
    const v12Heroes = Object.fromEntries(v12Agents.map((a) => [a.name, a]));
    const v16Heroes = Object.fromEntries(v16Agents.map((a) => [a.name, a]));
    const v26Heroes = Object.fromEntries(v26Agents.map(a => [a.name, a]));
    const v32Heroes = Object.fromEntries(v32Agents.map(a => [a.name, a]));
    const v37Heroes = Object.fromEntries(v37Agents.map(a => [a.name, a]));
    const v55Heroes = Object.fromEntries(v55Agents.map(a => [a.name, a]));
    const v58Heroes = Object.fromEntries(v58Agents.map(a => [a.name, a]));
    const v60Heroes = Object.fromEntries(v60Agents.map(a => [a.name, a]));
    const v61Heroes = Object.fromEntries(v61Agents.map(a => [a.name, a]));
    const v88Heroes = Object.fromEntries(v88Agents.map(a => [a.name, a]));
    const v95Heroes = Object.fromEntries(v95Agents.map(a => [a.name, a]));
    const v97Heroes = Object.fromEntries(v97Agents.map(a => [a.name, a]));
    const v101Heroes = Object.fromEntries(v101Agents.map(a => [a.name, a]));
    const v102Heroes = Object.fromEntries(v102Agents.map(a => [a.name, a]));
    const v107Heroes = Object.fromEntries(v107Agents.map(a => [a.name, a]));
    const v110Heroes = Object.fromEntries(v110Agents.map(a => [a.name, a]));
    const v124Heroes = Object.fromEntries(v124Agents.map(a => [a.name, a]));
    const v127Heroes = Object.fromEntries(v127Agents.map(a => [a.name, a]));
    const byName = Object.fromEntries(v129Agents.map(a => [a.name, a]));
    const v136Heroes = Object.fromEntries(v136Agents.map(a => [a.name, a]));

    function humanOnlyClassicHeroes(version = Infinity) {
        if (version >= 95) return [];
        if (version >= 45) return ['職業殺手'];
        if (version >= 42) return ['小馬哥', '黑玫瑰'];
        if (version >= 40) return ['小馬哥', '閃靈', '黑玫瑰'];
        if (version >= 12 && version < 16) return ['黑玫瑰', '六姐'];
        return version >= 3 ? ['黑玫瑰'] : [];
    }

    function factionOnlyBotHeroes(version = Infinity) {
        if (version >= 112) return [];
        if (version >= 95) return ['閃靈', '貝雷帽', '黑玫瑰', '致命香水', '職業殺手'];
        if (version >= 76) return ['閃靈', '貝雷帽', '黑玫瑰', '致命香水'];
        if (version >= 63) return ['閃靈', '貝雷帽', '黑玫瑰'];
        if (version >= 55) return ['閃靈', '貝雷帽'];
        return version >= 15 && version < 45 ? ['刀鋒'] : [];
    }

    function canDraftHero(hero, seat, version) {
        if (!hero) return false;
        if (!seat.ai) return true;
        return !hero.special && !humanOnlyClassicHeroes(version).includes(hero.name) &&
            (seat.role !== '打醬油' || !factionOnlyBotHeroes(version).includes(hero.name));
    }

    const lockedSkills = {
        ...previousSkills,
        亮劍: '可將手中的【試探】或【退回】當作鎖定直達情報傳出。收件人必收。',
        預謀: '可將手中的【調包】當作鎖定直達情報傳出。收件人必收。',
        換日: '每回合限一次，可將一張黑色手牌當作鎖定直達情報傳出。收件人必收。',
        攻守兼備: '傳出鎖定直達情報或結算自己的【調虎離山】後，可摸兩張牌，再將一張手牌放回牌庫頂。',
        棄卒保帥: '潛伏技。你傳出的情報被他人【調包】時，可亮出角色，摸五張牌（最多補到六張），再將兩張手牌放回牌庫頂。'
    };
    const v11Skills = {
        ...lockedSkills,
        亮劍: '你可把【試探】或【退回】當直達情報傳給一人，由對方選擇收下或拒收。',
        換日: '每回合限一次。你可把黑色密電或黑色文本改用直達。所有人都知道是黑情報，收件人可拒收。',
        就計: '潛伏技。成為【試探】的目標時，可亮出角色牌並摸兩張牌。',
        攻守兼備: '自己的【調虎離山】生效後，可摸兩張牌，再將一張手牌放回牌庫頂。'
    };
    delete v11Skills.預謀;
    const v12Skills = Object.fromEntries(v12Agents.flatMap((a) => a.skills.map((k) => [k, v11Skills[k]])));
    Object.assign(v12Skills, {
        鬼手: '限定技。自己的佈局階段，可將一張手牌直接置入一名其他存活角色的情報區。',
        合謀: '自己的佈局階段開始時，必須指定一名其他存活角色摸兩張牌。',
        狙擊: '限定技。自己的佈局或情報爭奪階段，可燒毀一名其他存活角色面前的一張情報，顏色不限。',
        英雄: '每當你獲得黑情報時，可摸兩張牌。若這張黑情報使你陣亡，可改令一名存活角色摸兩張牌。',
        英雄本色: '當你獲得其他角色傳出的黑情報時，摸一張牌，並可直接置入一張黑情報到一名其他存活角色面前。陣亡時也能發動。',
        亮劍: '你可把手中的【退回】當作己方顏色的直達情報傳給一人，由對方選擇收下或拒收。',
        偷天: '當其他角色接收你傳出的黑情報時，可將其面前一張真情報交給任一存活角色作為手牌，並摸兩張牌。',
        速譯: '每次情報傳到你面前，或在你面前被【調包】時，可免費使用一次【破譯】並摸一張牌。明牌、暗牌和強制收件皆可。',
        攻守兼備: '自己的【調虎離山】生效後，摸三張牌，可再將一張手牌交給一名其他存活角色。',
        棄卒保帥: '限定技。自己回合傳出的情報被他人【調包】時，可摸六張牌（手牌最多補到六張），然後可將三張手牌交給同一名其他存活角色。'
    });
    const v13Skills = {
        ...v12Skills,
        英雄本色: '收下任何角色（包含自己）傳出的黑情報時，摸一張牌，並可直接將一張黑情報置入一名其他存活角色的情報區。陣亡時也能發動。'
    };
    const v14Skills = {
        ...v13Skills,
        英雄本色: '收下任何角色（包含自己）傳出的黑情報，或從【真偽莫辨】分到黑情報時，摸一張牌，並可直接將一張黑情報置入一名其他存活角色的情報區。陣亡時也能發動。'
    };
    const v16Skills = {
        ...Object.fromEntries(v16Agents.flatMap((a) => a.skills.map((k) => [k, v14Skills[k]]))),
        鬼手: '限定技。自己的佈局階段，可將一張手牌直接放入自己或任一其他存活角色的情報區。',
        城府: '成為【試探】的目標時，先摸兩張牌，再照常結算試探。',
        合謀: '自己的佈局階段開始時，指定一名存活角色摸兩張牌。可以指定自己。',
        狙擊: '限定技。自己的佈局或爭奪階段，可燒毀其他存活角色面前至多兩張情報。每張可分別指定目標，顏色不限。',
        英雄: '每當你獲得黑情報，可摸三張牌。若因此陣亡，可改指定一名存活角色摸三張牌。',
        英雄本色: '收下傳出的黑情報（含退回自己的情報），或從【真偽莫辨】分到黑情報時，摸一張牌。接著可直接在另一名存活角色面前放一張黑情報。即使因此陣亡也能發動。',
        亮劍: '可將手中的【試探】或【退回】當作己方顏色的直達情報傳給一人，由對方選擇收下或拒收。',
        擊殺: '自己回合開始時，可直接在一名存活角色面前放一張黑情報。可以指定自己，無須消耗手牌。',
        陰謀: '其他角色收下你傳出的黑情報時，可選擇一名其他角色，隨機抽取其一張手牌。',
        陽謀: '每當你獲得黑情報並存活，可選擇一名其他角色，隨機抽取其一張手牌。',
        偷天: '自己回合開始時，可取走場上任一張紅色或藍色情報，交給一名存活角色作為手牌。可以交給自己。',
        隔牆有耳: '每當場上有【試探】結算，你自動摸一張牌。',
        調度: '自己的佈局階段限一次。可將一張手牌交給另一名存活角色，然後摸一張牌。',
        拷問: '你使用的【試探】結算後，可從牌庫摸兩張牌。',
        攻守兼備: '每當你用【截獲】、【調虎離山】、【調包】或【退回】干擾他人傳出的情報並生效，摸三張牌。',
        棄卒保帥: '你傳出的情報每次被他人的【截獲】、【調虎離山】、【調包】或【退回】干擾時，將手牌補至六張。'
    };
    const v17Skills = {
        ...v16Skills,
        英雄本色: '收下傳出的黑情報（含退回自己的情報），或從【真偽莫辨】分到黑情報時，可直接在另一名存活角色面前放一張黑情報。即使因此陣亡也可發動。',
        拷問: '你使用的【試探】結算後，若目標還有手牌，你可隨機抽取其一張手牌，再從牌庫摸兩張牌。',
        狙擊: '限定技。自己的佈局或爭奪階段，可燒毀其他存活角色面前至多兩張情報，顏色不限。逐張選擇，可燒兩人各一張，也可燒同一人兩張。'
    };
    const v19Skills = {
        ...v17Skills,
        狙擊: '每局可用三次。自己的佈局或爭奪階段，可燒毀任一存活角色（含自己）面前的一張情報，顏色不限。可在同一回合連用，也可留到之後的回合。',
        攻守兼備: '每當你的【截獲】、【調虎離山】、【調包】或【退回】成功干擾他人傳出的情報，你摸兩張牌。'
    };
    const v21Skills = {
        ...v19Skills,
        英雄本色: '每當你獲得一張黑情報（含技能直接放入的黑情報），可在另一名存活角色面前放一張黑情報。即使你因此陣亡，也可發動。'
    };
    const v22Skills = {
        ...v21Skills,
        速譯: '每次情報傳到你面前，或在你面前被【調包】後，你可發動一次【速譯】，查看這張情報並摸一張牌。明牌、暗牌和強制收件時都可發動。'
    };
    const blackReceiptBurnHint = '發動後會自動燒毀你剛收到的黑情報。';
    const v26Skills = {
        ...v22Skills,
        英雄本色: '每當你獲得一張黑情報（含技能直接放入的黑情報），可在另一名存活角色面前放一張黑情報。' +
            blackReceiptBurnHint + '即使這張情報使你陣亡，仍可放置黑情報。',
        英雄: '每當你獲得黑情報，可摸三張牌。' + blackReceiptBurnHint + '若這張情報使你陣亡，可改指定一名存活角色摸三張牌。',
        合謀: '自己的佈局階段開始時，指定一名其他存活角色摸三張牌，或由自己摸兩張牌。',
        陰謀: '每當你傳出一張情報，可從一名其他存活角色手中隨機抽取一張牌。',
        陽謀: '每當你獲得一張黑情報，可從一名其他存活角色手中隨機抽取一張牌。' + blackReceiptBurnHint,
        拷問: '你的【試探】結算後，若目標仍有手牌，你可隨機抽取其中一張，再摸三張牌。',
        亮劍: '你可將手中的【試探】或【退回】當作己方顏色的直達情報傳給一人。對方可收下或拒收，這張情報無法被【調包】。',
        愛情: '自己的佈局階段限一次。可燒毀任一存活角色面前的一張黑情報。',
        悼亡: '每當一名角色陣亡，你將自己的手牌補至六張。'
    };
    const v27Skills = {
        ...v26Skills,
        英雄本色: '每輪限一次。獲得一張黑情報時，你可在另一名存活角色面前放一張黑情報。' +
            blackReceiptBurnHint + '若因此陣亡，仍可發動。',
        陽謀: '每輪限一次。' + v26Skills.陽謀,
        英雄: '每輪限一次。' + v26Skills.英雄,
        擊殺: '自己的回合開始時，可在任一存活角色面前直接放一張黑情報。這張情報無法移除，置入時不觸發收黑技能。若是第三張黑情報，該角色直接陣亡。',
        探底: '自己的佈局階段，可打出一張【退回】，私下查看一名其他存活角色的陣營，然後摸三張牌。'
    };
    const roundBurnRule = '發動後會自動燒毀你剛收到的黑情報，每輪最多燒毀一張。';
    const v28Skills = {
        ...v27Skills,
        英雄本色: '每次獲得一張黑情報，你可在另一名存活角色面前放一張黑情報。若你因收下這張情報而陣亡，仍可發動。' + roundBurnRule,
        陽謀: '每次獲得一張黑情報，你可從一名其他存活角色手中隨機抽取一張手牌。' + roundBurnRule,
        英雄: '每次獲得黑情報，你可摸三張牌。若因這張情報陣亡，可改由一名存活角色摸三張牌。' + roundBurnRule
    };
    const v31Skills = {
        ...v28Skills,
        愛情: '自己的佈局階段限一次。可燒毀任一存活角色面前的一張黑情報，包括【擊殺】放置的黑情報。',
        擊殺: '自己的回合開始時，可在任一存活角色面前直接放一張黑情報。' + killRemovalRule +
            '置入時不觸發收黑技能。若是第三張黑情報，該角色直接陣亡。'
    };
    const v32Skills = { ...v31Skills, 隔牆有耳: '每個回合第一次有【試探】結算後，你摸一張牌。' };
    const v33Skills = {
        ...v32Skills,
        復寫: '限定技。自己的回合中，可選一名其他存活角色，以對方面前所有情報的副本取代自己的情報。此後雙方的情報各自結算。',
        以假亂真: '你面前的黑情報視為己方真情報，也不計入瀕死張數。湊齊三張己方情報時，你的陣營獲勝。',
        捷報: '你面前合計有兩張真情報時，你的陣營立即獲勝。紅、藍情報可以混搭。',
        易容: '每輪限一次。自己的回合中，可化身為一名其他存活角色，直到下次易容。保留自己的手牌、情報與陣營，並以新角色的起始狀態和技能次數上場。'
    };
    const v35Skills = {
        ...v33Skills,
        攻守兼備: '每當你用【截獲】、【調虎離山】、【調包】或【退回】成功干擾情報，你摸兩張牌。自己發出的情報也適用。',
        捷報: '你面前合計有三張真情報時，你的陣營立即獲勝。紅、藍情報可以混搭。'
    };
    const v36Skills = {
        ...v35Skills,
        棄卒保帥: '你傳出的情報每次被他人的【截獲】、【調虎離山】、【調包】或【退回】干擾時，將手牌補至八張。',
        悼亡: '每當一名角色陣亡，你將自己的手牌補至八張。'
    };
    const v40Skills = {
        ...v36Skills,
        亮劍: '你可將手中的【試探】或【退回】當作己方顏色的直達情報傳給一人。這份情報無法被【調包】。',
        密令: '傳出直達情報時，你可下達密令，指定的收件人不能拒收。其他人仍可用【截獲】接手，這份情報全程不能被【調包】或【調虎離山】。'
    };
    const v41Skills = {
        ...v40Skills,
        愛情: '自己的佈局階段限一次。選擇一名存活角色（可選自己），燒毀其面前的一張黑情報，或讓該角色摸兩張牌。【擊殺】放置的黑情報也可燒毀。'
    };
    const v42Skills = {
        ...v41Skills,
        狙擊: '每局可用兩次。自己的佈局或爭奪階段，可燒毀一名存活角色（可選自己）面前的任意一張情報。任何回合收件結算時，也可在情報亮出後、判定勝負或瀕死前發動。'
    };
    const v43Skills = {
        ...v42Skills,
        狙擊: '每局可用兩次。自己的佈局或爭奪階段，可燒毀一名存活角色（可選自己）面前的任意一張情報。任何回合收件結算時，也可在情報亮出後、判定勝負或陣亡前發動。',
        以假亂真: '你面前的黑情報視為己方真情報，不計入陣亡所需的三張黑情報。湊齊三張己方情報時，你的陣營獲勝。'
    };
    const v45Skills = {
        ...v43Skills,
        合謀: '自己的佈局階段開始時，指定一名存活角色。指定自己時，你摸三張牌。指定他人時，由他摸四張牌。',
        速譯: '每次情報傳到你面前，或在你面前被【調包】後，自動查看這張情報並摸兩張牌。明牌、暗牌與強制收件都會發動。手牌已滿時仍能查看。',
        血染玫瑰: '每局兩次，每個自己的佈局階段限一次。指定一名其他存活角色，翻開牌庫頂一張牌後放回。翻黑可將手中至多兩張黑情報逐張置於他面前，翻紅或藍至多一張。首次發動時亮出角色，翻牌即消耗次數。',
        亮劍: '你屬於紅方或藍方時，可將手中的【試探】或【退回】當作己方顏色的直達情報傳給一人。這份情報無法被【調包】。'
    };
    const v46Skills = {
        ...v45Skills,
        合謀: '自己的佈局階段開始時，指定一名其他存活角色，隨機抽取他的兩張手牌。張數以對方的手牌和你的手牌空位為限。',
        拷問: '你的【試探】結算後，若目標仍有手牌，你可隨機抽取其中一張，再摸兩張牌。',
        探底: '自己的佈局階段，可打出一張【退回】，私下查看一名其他存活角色的陣營，然後摸兩張牌。',
        速譯: '情報傳到你面前，或在你面前被【調包】後，自動私下查看這張情報。每回合第一次查看時，指定一名其他存活角色，隨機抽取他的一張手牌。明牌、暗牌與強制收件都適用。',
        棄卒保帥: '自己回合內，你傳出的情報首次被他人的【截獲】、【調虎離山】、【調包】或【退回】干擾時，可先棄一張手牌，然後將手牌補至八張。'
    };
    const turnBurnRule = '自己回合摸牌前，自動燒毀面前最早收到的一張普通黑情報。';
    const roseTurnBurnRule = '摸牌前若面前有【血染玫瑰】置入的黑情報，累計一次。每滿兩次，另燒最早的一張玫瑰黑情報。面前已無玫瑰黑時，次數歸零。';
    const receiptSkills = burnRule => ({
        英雄: '每次獲得普通黑情報，你可摸三張牌。若因此陣亡，可改指定一名存活角色摸三張牌。' + burnRule,
        英雄本色: '每次獲得普通黑情報，你可在另一名存活角色面前放一張黑情報。若因此陣亡，仍可發動。' + burnRule,
        陽謀: '每次獲得普通黑情報，你可從一名其他存活角色手中隨機抽取一張牌。' + burnRule
    });
    const v49Skills = {
        ...v46Skills,
        棄卒保帥: '自己回合內，你傳出的情報首次被他人的【截獲】、【調虎離山】、【調包】或【退回】干擾時，指定一名存活角色（可選自己），將其手牌補至八張。',
        ...receiptSkills(turnBurnRule),
        血染玫瑰: v45Skills.血染玫瑰 + '置入的黑情報只有【愛情】能燒毀，置入與因此陣亡時均略過收黑技能。',
        愛情: '自己的佈局階段限一次。指定一名存活角色（可選自己），燒毀其面前一張黑情報，或讓該角色摸兩張牌。可燒毀【擊殺】與【血染玫瑰】置入的黑情報。',
        狙擊: v43Skills.狙擊 + '【擊殺】與【血染玫瑰】置入的黑情報不在可選範圍。'
    };
    const v51Skills = {
        ...v49Skills,
        偷天: '自己回合摸牌前，可指定一名其他存活角色，從他面前選一張真情報收入手牌。若他有手牌且你還有空位，接著從他手中隨機抽一張。',
        陰謀: v49Skills.陰謀 + '你打出的每張【真偽莫辨】只在開始分配情報時觸發一次。'
    };
    const v55Skills = {
        ...v51Skills,
        ...receiptSkills(turnBurnRule + roseTurnBurnRule),
        血染玫瑰: v45Skills.血染玫瑰 + roseRemovalRule + '置入與因此陣亡時均略過收黑技能。'
    };
    const v58Skills = {
        ...v55Skills,
        調香: '每次從牌庫摸牌前，你可以先棄置至多等同本次應摸張數的手牌，再依原效果摸牌，手牌上限八張。自己的摸牌階段與回合外摸牌皆可發動。'
    };
    const v59Skills = {
        ...v58Skills,
        英雄本色: '每次獲得普通黑情報，你可在另一名存活角色面前放一張黑情報。若因此陣亡，仍可放黑。存活時，每次發報傳出黑情報或以本技能放黑，立即摸一張牌。' + turnBurnRule + roseTurnBurnRule,
        血染玫瑰: '自己回合開始時，可在一名存活角色（可選自己）面前直接放一張玫瑰黑情報，無須出牌或翻牌。每局限三次。' + roseRemovalRule + '置入與因此陣亡時均略過收黑技能。',
        拷問: '佈局階段可將【退回】當作【試探】使用。每次你使用【試探】，私下查明目標陣營。同陣營的目標摸兩張牌，不同陣營的目標自行棄置兩張手牌，手牌不足兩張則全棄。'
    };
    delete v59Skills.探底;
    const v60Skills = {
        ...v59Skills,
        英雄本色: '每次獲得普通黑情報，你可在另一名存活角色面前放一張黑情報。若因此陣亡，仍可放黑。存活時，每次以【英雄本色】放黑，立即摸一張牌。一般發報傳黑不摸牌。' + turnBurnRule + roseTurnBurnRule,
        拷問: v59Skills.拷問 + '每個自己的回合首次成功結算【拷問】後，你摸一張牌。【拷問】不限發動次數，只有你的補牌效果每回合限一次。'
    };
    const autoBurn = '自己摸牌前，自動燒毀一張普通黑情報。';
    const v61Skills = {
        ...v60Skills,
        鬼手: '限定技。佈局時，可將一張手牌直接放入任一人的情報區。',
        合謀: '佈局開始時，隨機抽取另一人的兩張手牌。',
        狙擊: '自己的佈局、爭奪階段或任何人收下情報時，可燒毀一張情報。每局兩次。',
        血染玫瑰: '自己回合開始時，可在任一人面前放一張玫瑰黑情報。每局三次。',
        英雄: '收到普通黑情報時，可摸三張牌。若因此陣亡，可改讓一人摸三張。' + autoBurn,
        愛情: '佈局時，可替一人燒毀一張黑情報，或讓他摸兩張牌。可選自己，每回合一次。',
        英雄本色: '收到普通黑情報時，可在另一人面前放一張黑情報，再摸兩張牌。若因此陣亡，仍可放黑。' + autoBurn,
        亮劍: '紅、藍方可將【試探】或【退回】當作己方色直達情報，且無法被【調包】。',
        密令: '傳出直達情報時，可令對方必須收下。其他人只能用【截獲】接手。',
        擊殺: '自己回合開始時，可在任一人面前放一張黑情報。只有【愛情】能燒毀它。',
        陰謀: '傳出情報時，可隨機抽取另一人的一張手牌。每張【真偽莫辨】只觸發一次。',
        陽謀: '收到普通黑情報時，可隨機抽取另一人的一張手牌。' + autoBurn,
        偷天: '自己摸牌前，可拿走另一人面前的一張真情報，再隨機抽他一張手牌。',
        調度: '佈局時，可交給另一人一張手牌，再摸一張。每回合一次。',
        速譯: '情報傳到你面前或在你面前被【調包】時，私下查看它。每回合首次查看時，隨機抽取另一人的一張手牌。',
        探底: '你可將【退回】和【試探】互換使用。',
        拷問: '你的【試探】結算後，可隨機抽取對方兩張手牌。',
        攻守兼備: '用【截獲】、【調虎離山】、【調包】或【退回】成功干擾情報時，摸兩張牌。',
        調香: '每次摸牌前，可先棄牌，張數不得超過本次摸牌數。',
        棄卒保帥: '自己回合內，傳出的情報首次被他人干擾時，指定一人將手牌補至八張。',
        復寫: '限定技。自己回合內，可將面前的情報全部換成另一人面前情報的副本。',
        以假亂真: '你的黑情報算作己方真情報，三黑也不會陣亡。',
        捷報: '你收集到三張真情報就獲勝，紅藍可混搭。',
        易容: '自己回合內，可化身為另一名存活角色，保留手牌、情報與陣營。每輪一次。'
    };
    const v62Skills = {
        ...v61Skills,
        拷問: v61Skills.拷問 + '自己的回合內，對每人限一次。'
    };
    const v63Skills = {
        ...v62Skills,
        拷問: '你的【試探】結算後，可隨機抽取對方兩張手牌，再摸兩張牌。每回合一次。',
        英雄本色: '收到普通黑情報時，可在另一人面前放一張黑情報，再摸三張牌。若因此陣亡，仍可放黑。' + autoBurn
    };
    const v72Skills = {
        ...v63Skills,
        攻守兼備: '用【截獲】、【調虎離山】、【調包】或【退回】成功干擾情報時，每名玩家的回合首次摸三張牌，同一回合之後每次摸兩張牌。',
        棄卒保帥: v63Skills.棄卒保帥 + '指定他人時，你再摸兩張牌。',
        血染玫瑰: '自己回合開始時，可在任一人面前放一張玫瑰黑情報，再摸一張牌。每局最多三次。'
    };
    const v73Skills = {
        ...v72Skills,
        陰謀: '傳出情報時，可隨機抽取另一人的一張手牌。'
    };
    const v74Skills = {
        ...v73Skills,
        合謀: '自己回合的任意階段可發動一次。選一名其他存活角色，隨機抽取他的兩張手牌。張數以對方手牌和你的手牌空位為限。'
    };
    const v75Skills = {
        ...v74Skills,
        偷天: '自己摸牌前，可拿走另一人面前的一張真情報，再隨機抽他一張手牌。若可拿的真情報只有一種顏色，也可保留所有情報，改從任一名其他存活角色手中隨機抽一張牌。'
    };
    const v77Skills = {
        ...v75Skills,
        鬼手: v75Skills.鬼手 + '閃靈仍可在結算時發動【狙擊】。',
        英雄: '收到普通黑情報時，可摸三張牌。' + autoBurn,
        悼亡: '每當有人陣亡（包括你自己），指定一名存活角色將手牌補至八張。你仍存活時可選自己。'
    };
    const perfumeDraws = Object.freeze({
        interference: Object.freeze([3, 2]),
        normal: 3,
        quiet: 4
    });
    const perfumeTurnDraw = count => count ? perfumeDraws.normal : perfumeDraws.quiet;
    const v78Skills = {
        ...v77Skills,
        攻守兼備: '用【截獲】、【調虎離山】、【調包】或【退回】成功干擾情報時，本輪第一次摸 ' +
            perfumeDraws.interference[0] + ' 張牌，第二次摸 ' + perfumeDraws.interference[1] +
            ' 張牌，第三次起仍可干擾但不摸牌。自己的情報也算，手牌已滿照樣計次。每次你的回合開始時重置，開局至首次回合前也算一輪。',
        調香: '摸牌階段改摸 ' + perfumeDraws.normal + ' 張牌。若上一輪沒有成功干擾，改摸 ' + perfumeDraws.quiet +
            ' 張牌。每次摸牌前，可先棄牌，張數不得超過本次摸牌數。'
    };
    const v80Skills = {
        ...v78Skills,
        隔牆有耳: '每當場上有【試探】結算後，你摸一張牌。',
        探底: '可將【試探】當【退回】。將【退回】當【試探】時，私下查明目標的陣營，沒有摸棄效果，仍觸發試探相關技能。'
    };
    const v81Skills = {
        ...v80Skills,
        拷問: '自己的回合內，你的【試探】結算後，可隨機抽取對方兩張手牌，再摸兩張牌。每回合對每人限一次。略過或沒抽到手牌不計次，也不補牌。'
    };
    const v83Skills = {
        ...v81Skills,
        英雄本色: '每次收到普通黑情報，可在另一名存活角色面前放一張黑情報，再摸一張牌。放黑不消耗手牌。若因收黑陣亡，仍可放黑，但不摸牌。' + autoBurn,
        棄卒保帥: '自己回合內，傳出的情報首次被他人干擾時，指定一名存活角色（可選自己），將其手牌補至八張。指定他人時，你再摸三張牌，即使對方手牌已滿也一樣。'
    };
    const v88Skills = {
        鬼手: '限定技。佈局時，可將一張手牌放入自己或他人的情報區。閃靈可在結算時發動【狙擊】。',
        城府: '被【試探】時，先摸兩張牌，再結算【試探】。',
        合謀: '自己的回合中，任何階段都可隨機抽取他人一張手牌。每回合最多三次，可重複選同一人。',
        狙擊: '自己的佈局或爭奪階段，或有人收下情報時，可燒毀任一人的一張情報。每局兩次。',
        血染玫瑰: '回合開始時，可在任一人的情報區新增一張玫瑰黑情報，再摸一張牌。每局最多三次。',
        英雄: '收到普通黑情報後若仍存活，可指定一人摸四張牌，包含自己。' + autoBurn,
        悼亡: '每當有人陣亡（含自己），指定一名存活角色將手牌補至八張。你仍存活時可選自己。',
        精明: '自己的摸牌階段摸三張牌。',
        愛情: '佈局時，可替自己或他人燒毀一張黑情報，或讓該角色摸兩張牌。每回合一次。',
        英雄本色: '收到普通黑情報時，可在他人情報區新增一張黑情報。即使因收黑陣亡，仍可發動。' + autoBurn,
        亮劍: '紅、藍方可將【試探】或【退回】當作己方顏色的直達情報傳出。這張情報無法被【調包】。',
        密令: '傳出直達情報時，可指定收件人必須收下。其他人只能用【截獲】接手。',
        擊殺: '回合開始時，可在自己或他人的情報區新增一張黑情報。這張情報只有【愛情】能燒毀。',
        陰謀: '傳出情報時，可隨機抽取另一名角色的一張手牌。',
        陽謀: '收到普通黑情報時，可隨機抽取他人的一張手牌。' + autoBurn,
        妙手: '自己摸牌前，可隨機抽取他人的一張手牌。略過後仍可發動【偷天】。',
        偷天: '自己摸牌前，可將他人的一張真情報收入手牌，或燒毀自己的一張普通黑情報。【血染玫瑰】與【擊殺】新增的黑情報受保護。',
        隔牆有耳: '每當場上有【試探】結算，你就摸一張牌。',
        調度: '佈局時，可交給他人一張手牌，再摸一張牌。每回合一次。',
        速譯: '情報傳到你面前或在你面前被【調包】時，私下查看牌面。每回合首次查看時，隨機抽取他人的一張手牌。',
        探底: '可將【試探】當作【退回】。用【退回】試探時，私下查明對方陣營，略過摸牌或棄牌，照常觸發相關技能。',
        拷問: '自己的【試探】結算後，可隨機抽取對方至多兩張手牌，再摸兩張牌。每回合對每人限一次。抽到手牌才計次並摸牌。',
        攻守兼備: '每輪成功干擾情報，第一次摸 ' + perfumeDraws.interference[0] + ' 張，第二次摸 ' + perfumeDraws.interference[1] +
            ' 張。【截獲】【調虎離山】【調包】【退回】都算，干擾自己的情報或手牌已滿也計次。自己的回合開始時重置，開局到首次回合前也算一輪。',
        調香: '摸牌階段摸 ' + perfumeDraws.normal + ' 張牌，若上輪未成功干擾則摸 ' + perfumeDraws.quiet +
            ' 張。除重鑄外，每次摸牌前可先棄牌，張數以本次摸牌數為限。',
        棄卒保帥: '自己傳出的情報首次受他人干擾時，指定一人（可選自己）將手牌補至八張，你再摸三張牌。同回合第二次起，可隨機抽取當次干擾者的一張手牌。',
        復寫: '限定技。自己的回合中，可複製另一名存活角色的全部情報，取代你原有的情報。',
        以假亂真: '你的黑情報都視為己方真情報。即使集滿三張黑情報，也不會陣亡。',
        捷報: '集齊三張真情報，己方立即獲勝。紅、藍情報可合併計算。',
        易容: '自己的回合中，可化身為另一名存活角色，保留自己的手牌、情報與陣營。每輪一次。'
    };
    const v89Skills = {
        ...v88Skills,
        狙擊: '自己的佈局或爭奪階段，或有人收下情報時，可燒毀任一人的一張情報。每局兩次。燒毀【擊殺】或【血染玫瑰】的黑情報需消耗兩次。這兩種情報剛放下時，只能燒毀該張。',
        擊殺: '回合開始時，可在自己或他人的情報區新增一張黑情報。可用一次【愛情】或兩次【狙擊】燒毀。',
        血染玫瑰: '回合開始時，可在任一人的情報區新增一張玫瑰黑情報，再摸一張牌。每局最多三次。玫瑰黑可用一次【愛情】或兩次【狙擊】燒毀。',
        愛情: '佈局時，可替自己或他人燒毀一張黑情報，或讓該角色摸兩張牌。每回合一次。也能燒毀【擊殺】和【血染玫瑰】的黑情報。'
    };
    const v94Skills = {
        ...v89Skills,
        愛情: '佈局時，可替自己或他人燒毀一張黑情報，或讓該角色摸一張牌。若他只有零或一張手牌，改摸兩張牌。每回合一次。也能燒毀【擊殺】和【血染玫瑰】的黑情報。',
        妙手: '自己摸牌前，可指定手牌至少兩張的其他角色，隨機抽取他的一張手牌。略過後仍可發動【偷天】。',
        偷天: '自己摸牌前，可將他人的一張真情報收入手牌，或燒毀自己一張普通黑情報。不能連續兩輪拿同一人的情報。【血染玫瑰】與【擊殺】新增的黑情報受保護。',
        速譯: '情報傳到你面前或在你面前被【調包】時，私下查看牌面。每回合首次查看時，指定手牌至少兩張的其他角色，隨機抽取他的一張手牌。'
    };
    const v95PerfumeDraws = Object.freeze({ ...perfumeDraws, interference: Object.freeze([4, 3]) });
    const v123PerfumeDraws = Object.freeze({ ...perfumeDraws, interference: Object.freeze([5, 4]) });
    const perfumeDrawsForVersion = bySkillVersion(version => version >= 123 ? v123PerfumeDraws : version >= 95 ? v95PerfumeDraws : perfumeDraws);
    const advancedPlacementRule = '這種情報要用一次【愛情】或兩次【狙擊】才能燒毀。';
    const advancedAutoBurn = autoBurn + advancedBlack + '每兩次摸牌前才燒毀一張。';
    const v95Skills = {
        ...v94Skills,
        狙擊: '自己的佈局或爭奪階段，或有人收下情報時，可燒毀任一人的一張情報。每局兩次。燒毀' + advancedBlack +
            '需消耗兩次，剛新增時只能燒毀該張。',
        血染玫瑰: '回合開始時，可在任一人的情報區新增一張' + advancedBlack + '，再摸一張牌。每局最多三次。' + advancedPlacementRule,
        擊殺: '回合開始時，可在任一人的情報區新增一張' + advancedBlack + '。' + advancedPlacementRule,
        英雄: '收到普通黑情報後若仍存活，可指定一人摸四張牌，包含自己。' + advancedAutoBurn,
        愛情: '佈局時，可替自己或他人燒毀一張黑情報，或讓該角色摸一張牌。若他只有零或一張手牌，改摸兩張牌。每回合一次。' +
            advancedBlack + '也能燒毀。',
        英雄本色: '收到普通黑情報時，可在他人情報區新增一張黑情報，再摸兩張牌。因收黑陣亡時仍可新增，但不摸牌。' + advancedAutoBurn,
        陽謀: '收到普通黑情報時，可隨機抽取他人的一張手牌。' + advancedAutoBurn,
        偷天: '自己摸牌前，可將他人的一張真情報收入手牌，或燒毀自己一張普通黑情報。不能連續兩輪拿同一人的情報。不能燒毀' +
            advancedBlack + '。',
        攻守兼備: '每輪成功干擾情報，第一次摸 ' + v95PerfumeDraws.interference[0] + ' 張，第二次摸 ' + v95PerfumeDraws.interference[1] +
            ' 張。【截獲】【調虎離山】【調包】【退回】都算，干擾自己的情報或手牌已滿也計次。自己的回合開始時重置，開局到首次回合前也算一輪。',
        棄卒保帥: '自己回合傳出的情報每次受他人干擾時，可指定一人（可選自己）摸六張牌。每名角色每輪限指定一次。'
    };
    delete v95Skills.城府;
    const v96Skills = {
        ...v95Skills,
        棄卒保帥: '自己回合傳出的情報每次受他人干擾時，可指定一名其他存活角色摸六張牌，然後自己摸三張牌。每人每輪限指定一次。略過時不摸牌。',
        速譯: '情報傳到你面前或在你面前被【調包】時，私下查看牌面。主動收下後若被他人【調包】，看完新牌可改為拒收，本回合傳遞時跳過你。每回合首次查看時，指定手牌至少兩張的其他角色，隨機抽取他的一張手牌。'
    };
    const perfumeBurnRule = '可用一次【愛情】或兩次【狙擊】燒毀，致命香水陣亡時也可用【餘香】燒毀。';
    const v97Skills = {
        ...v96Skills,
        擊殺: v96Skills.擊殺.replace(advancedPlacementRule, perfumeBurnRule),
        血染玫瑰: v96Skills.血染玫瑰.replace(advancedPlacementRule, perfumeBurnRule),
        餘香: '當你陣亡時，可燒毀任一存活角色面前的一張情報，包括' + advancedBlack + '。'
    };
    const v98Skills = {
        ...v97Skills,
        血染玫瑰: '自己回合開始時，可將一張自己的黑色手牌轉為' + advancedBlack + '，置入自己或他人的情報區，再摸一張牌。每回合限一次。' +
            '即使是第三黑，也不觸發收黑技能。' + perfumeBurnRule,
        擊殺: '每局限一次。自己回合開始時，可指定一名存活角色（可選自己）直接陣亡。無須累積黑情報，不能用【狙擊】救援。陣亡技能照常結算。'
    };
    const v99Skills = {
        ...v98Skills,
        精明: '自己的摸牌階段多摸一張牌。一般摸三張，空手時摸四張。',
        陰謀: '傳出情報時，可選兩名不同的其他存活角色，從他們手中各隨機抽取一張手牌。若只有一人有牌，或手牌只剩一格空位，就只抽一人。',
        血染玫瑰: '自己回合開始時，可在自己或他人的情報區新增一張' + advancedBlack + '。每回合限一次，不消耗手牌，也不額外摸牌。' +
            '即使是第三黑，也不觸發收黑技能。' + perfumeBurnRule
    };
    const v101Skills = {
        ...v99Skills,
        英雄本色: '收到普通黑情報時，可在另一名存活角色面前新增一張黑情報。即使因此陣亡，仍可發動。' + advancedAutoBurn,
        義氣: '自己的佈局階段，可指定一名存活角色摸兩張牌（可選自己）。每回合限一次。'
    };
    const v102Skills = {
        ...v99Skills,
        英雄本色: '收到普通黑情報時，可給另一名存活角色一張黑情報。陣亡時也可反擊。',
        不屈: '收到黑情報後若仍存活，摸兩張牌。',
        血染玫瑰: '自己回合開始時，可在自己或他人的情報區新增一張' + advancedBlack + '。每回合限一次，不消耗手牌，也不額外摸牌。' + perfumeBurnRule
    };
    const v103Skills = {
        ...v102Skills,
        不屈: '收到黑情報後若仍存活，自動摸三張牌。',
        陰謀: '傳出情報時，可從其他存活角色手中隨機抽取至多兩張牌。每張分別選人，可重複選同一人。'
    };
    const v107Skills = {
        ...v103Skills,
        搜取: '其他角色陣亡時，可選一種顏色，在自己或他人面前新增一張情報，不消耗手牌。',
        愛情: '每回合佈局時限一次。可替自己或他人燒毀一張黑情報（含進階），或讓該角色摸三張牌。'
    };
    delete v107Skills.探底;
    const v108Skills = { ...v107Skills, 搜取: '每局限一次。' + v107Skills.搜取 };
    const v109Skills = {
        ...v108Skills,
        搜取: '每局限一次。有人陣亡後，自己的佈局階段可將一張手牌放入自己或其他存活角色的情報區。'
    };
    const inheritedQuickDecryptRule = '私下查看傳來或被【調包】的情報。主動收下後若被他人【調包】，看完可改為拒收。不能抽取手牌。';
    const v110Skills = {
        ...v109Skills,
        拷問: '自己的【試探】結算後，可隨機抽取對方至多兩張手牌。每回合對每人限一次。抽到手牌才計次。',
        血染玫瑰: '自己回合開始時，可在自己或他人的情報區新增一張' + advancedBlack + '。每回合限一次，不消耗手牌，也不額外摸牌。收黑技能照常發動。' + perfumeBurnRule,
        狙擊: '自己的佈局或爭奪階段，或有人收下情報時，可燒毀任一人的一張情報。每局兩次。燒毀' + advancedBlack + '需消耗兩次。',
        英雄本色: '收到普通或進階黑情報時，可給另一人一張黑情報。陣亡時也可反擊。',
        不屈: '收到黑情報後若仍存活，自動摸兩張牌。',
        陽謀: '收到普通或進階黑情報時，可隨機抽取他人的一張手牌。' + advancedAutoBurn,
        英雄: '收到普通或進階黑情報後若仍存活，可自己摸三張牌，或指定一名其他存活角色摸六張牌。' + advancedAutoBurn,
        傳譯: '陣亡時，可將【速譯】交給一名存活角色。他能私下看牌，主動收下後被他人【調包】也可改為拒收，但不能抽取手牌。',
        愛情: '每回合佈局時限一次。可替自己或他人燒毀一張黑情報（含進階），或選三張手牌交給一名能收下三張的其他存活角色，再自己摸三張牌。'
    };
    const v116Skills = {
        ...v110Skills,
        擊殺: '每當有人收到普通或進階黑情報並存活，你可在該角色面前追加一張普通黑情報。' + killAdditionRule,
        血染玫瑰: v110Skills.血染玫瑰.replace(perfumeBurnRule, v116AdvancedRemoval),
        餘香: '當你陣亡時，可燒毀任一存活角色面前的一張情報。不能燒毀' + advancedBlack + '。'
    };
    const v117Skills = {
        ...v116Skills,
        鬼手: '每局限一次。自己的佈局階段，可將一張手牌直接放入一名其他存活角色的情報區。閃靈可在結算時發動【狙擊】。'
    };
    const v123Skills = {
        ...v117Skills,
        血染玫瑰: '每有一名角色開始回合（含自己），就累積 1 點能量。自己回合開始時，可用 ' + roseEnergyCost + ' 點能量在自己或他人的情報區新增一張' + advancedBlack +
            '。每回合限一次，剩下的能量保留。不消耗手牌，也不額外摸牌。收黑技能照常發動。' + v116AdvancedRemoval,
        速譯: v117Skills.速譯.replace('每回合首次查看時，指定手牌至少兩張的其他角色，隨機抽取他的一張手牌。',
            '每回合前兩次查看時，都指定一名手牌至少兩張的其他角色，隨機抽取他的一張手牌。'),
        愛情: '佈局時可替自己或他人燒毀一張黑情報（含進階），也可選三張手牌交給一名能收下三張的其他存活角色，再自己摸三張牌。兩種效果每回合各限一次。',
        英雄: v117Skills.英雄.replace('可自己摸三張牌，或指定一名其他存活角色摸六張牌', '可自己摸三張牌，並可指定一名其他存活角色摸六張牌'),
        妙手: v117Skills.妙手.replace('隨機抽取他的一張手牌', '隨機抽取他的兩張手牌'),
        合謀: v117Skills.合謀.replace('每回合最多三次', '每回合最多四次'),
        調度: v117Skills.調度.replace('每回合一次', '每回合最多兩次'),
        拷問: v117Skills.拷問.replace('至多兩張手牌', '至多三張手牌'),
        攻守兼備: v117Skills.攻守兼備.replace('第一次摸 4 張，第二次摸 3 張',
            '第一次摸 ' + v123PerfumeDraws.interference[0] + ' 張，第二次摸 ' + v123PerfumeDraws.interference[1] + ' 張')
    };
    // Numbers behind the v124 classic skills. The engine, the BOTs and the texts below read this table,
    // so a balance change is made here and nowhere else.
    // game, round and turn limit the uses. The others count cards.
    // own: false leaves a black that came back to its own sender unanswered.
    // burn marks the skill that clears one ordinary black before each own draw. Three receipt skills did so until v123.
    const skillNumbers = {
        鬼手: { game: 4, third: false, draw: 1 },
        合謀: { turn: 2, game: 8 },
        狙擊: { game: 2, receipt: 'self', draw: 2 },
        血染玫瑰: { game: 4, third: false },
        英雄: { self: 2, other: 3 },
        悼亡: { draw: 3 },
        愛情: { game: 3, draw: 1 },
        英雄本色: { own: false },
        不屈: { burn: true },
        亮劍: { game: 1, draw: 1 },
        密令: { game: 3 },
        擊殺: { game: 3 },
        陰謀: { cards: 1, game: 5 },
        陽謀: { cards: 1 },
        妙手: { cards: 1, game: 6 },
        偷天: { game: 2 },
        隔牆有耳: { round: 1 },
        調度: { turn: 3, game: 14 },
        速譯: { turn: 1 },
        速譯抽牌: { game: 7 },
        拷問: { cards: 2, game: 5 },
        攻守兼備: { draws: [3, 2] },
        棄卒保帥: { self: 1, other: 3 }
    };
    const skillNumbersForVersion = bySkillVersion(version => version >= 124 ? skillNumbers : null);
    const countText = n => n > 10 ? '十' + '一二三四五六七八九'[n - 11] : ['零', '一', '兩', '三', '四', '五', '六', '七', '八', '九', '十'][n];
    // "每局兩次，每回合限一次。" from the limits in the table.
    const useLimit = ({ game, round, turn }) => [[game, '每局'], [round, '每輪'], [turn, '每回合']]
        .filter(([n]) => n).map(([n, span]) => span + (n === 1 ? '限一次' : '最多' + countText(n) + '次')).join('，');
    const limitText = numbers => useLimit(numbers) && useLimit(numbers) + '。';
    function v124SkillTexts(n) {
        const drawText = count => count ? '，再摸' + countText(count) + '張牌' : '';
        const removal = '【愛情】' + (n.狙擊.game >= 2 ? '一次、【狙擊】兩次可燒毀' : '可燒毀，【狙擊】不能') + '，【偷天】不能。';
        const [first, second] = n.攻守兼備.draws;
        return {
            ...v123Skills,
            鬼手: '自己的佈局階段可將一張手牌直接放入一名其他存活角色的情報區' + drawText(n.鬼手.draw) + (n.鬼手.third ? '。' : '。不能放他的第三張同色情報。') + limitText(n.鬼手) + (n.狙擊.receipt === true ? '閃靈可在結算時發動【狙擊】。' : ''),
            合謀: '自己的回合中，任何階段都可隨機抽取他人一張手牌。' + limitText(n.合謀) + (n.合謀.turn > 1 ? '可重複選同一人。' : ''),
            狙擊: '自己的佈局或爭奪階段' + ({ true: '，或有人收下情報時', self: '，或自己收下情報時' }[n.狙擊.receipt] || '') + '，可燒毀任一人的一張情報' + drawText(n.狙擊.draw) + '。' + limitText(n.狙擊) +
                (n.狙擊.game >= 2 ? '燒毀' + advancedBlack + '需消耗兩次。' : '不能燒毀' + advancedBlack + '。'),
            血染玫瑰: '自己回合開始時，可在自己或他人的情報區新增一張' + advancedBlack + '。' + (n.血染玫瑰.third === false ? '不能放他的第三張黑情報。' : '') +
                limitText({ ...n.血染玫瑰, turn: n.血染玫瑰.game > 1 && 1 }) +
                '不消耗手牌，也不額外摸牌。收黑技能照常發動。' + removal,
            英雄: '收到普通或進階黑情報後若仍存活，可自己摸' + countText(n.英雄.self) + '張牌，並可指定一名其他存活角色摸' + countText(n.英雄.other) + '張牌。' + limitText(n.英雄),
            悼亡: '每當有人陣亡（含自己），指定一名存活角色摸' + countText(n.悼亡.draw) + '張牌。你仍存活時可選自己。',
            愛情: '佈局時可替自己或他人燒毀一張黑情報（含進階）' + drawText(n.愛情.draw) + '。' + limitText({ ...n.愛情, turn: n.愛情.game !== 1 && 1 }),
            英雄本色: '收到別人給的普通或進階黑情報時，可給另一人一張黑情報。陣亡時也可反擊。自己傳出後轉回的黑情報不算。' + limitText(n.英雄本色),
            不屈: '自己摸牌前，自動燒毀一張普通黑情報。',
            亮劍: '紅、藍方可將【試探】或【退回】當作己方顏色的直達情報傳出' + drawText(n.亮劍.draw) + '。這張情報無法被【調包】。' + limitText(n.亮劍),
            密令: v123Skills.密令 + limitText(n.密令),
            擊殺: '有人收到普通或進階黑情報並存活時，可在該角色面前追加一張普通黑情報。' + limitText(n.擊殺) +
                '追加不算收黑' + (n.狙擊.receipt === true ? '，閃靈仍可用【狙擊】燒毀' : '') + '。陣亡技能照常發動。',
            陰謀: n.陰謀.cards > 1 ? v123Skills.陰謀 : '傳出情報時，可隨機抽取他人的一張手牌。' + limitText(n.陰謀),
            陽謀: '收到普通或進階黑情報時，可隨機抽取他人的一張手牌。' + limitText(n.陽謀),
            妙手: '自己摸牌前，可指定手牌至少兩張的其他角色，隨機抽取他的' + countText(n.妙手.cards) + '張手牌。' + limitText(n.妙手) + '略過後仍可發動【偷天】。',
            偷天: '自己摸牌前，可將他人的一張真情報收入手牌，或燒毀自己一張普通黑情報。' + limitText(n.偷天) +
                (n.偷天.game === 1 ? '' : '不能連續兩輪拿同一人的情報。') + '不能燒毀' + advancedBlack + '。',
            隔牆有耳: n.隔牆有耳.round === 1 ? '每輪第一次有【試探】結算後，你就摸一張牌。' : '每當場上有【試探】結算，你就摸一張牌。' + limitText(n.隔牆有耳),
            調度: '佈局時，可交給他人一張手牌，再摸一張牌。' + limitText(n.調度),
            速譯: '情報傳到你面前或在你面前被【調包】時，私下查看牌面，再決定是否收下。主動收下後若被他人【調包】，看完新牌可改為拒收，本回合傳遞時跳過你。' +
                '查看時可隨機抽取一名手牌至少兩張的其他角色一張手牌。' + limitText({ ...n.速譯抽牌, turn: n.速譯抽牌.game !== 1 && n.速譯.turn }),
            拷問: '自己的【試探】結算後，可隨機抽取對方' + (n.拷問.cards > 1 ? '至多' : '') + countText(n.拷問.cards) + '張手牌。' + limitText(n.拷問) + '每回合對每人限一次。抽到手牌才計次。',
            攻守兼備: (first === second ? '每輪前兩次成功干擾情報，各摸 ' + first + ' 張' :
                '每輪成功干擾情報，第一次摸 ' + first + ' 張' + (second ? '，第二次摸 ' + second + ' 張' : '')) +
                '。【截獲】【調虎離山】【調包】【退回】都算，干擾自己的情報或手牌已滿也計次。自己的回合開始時重置，開局到首次回合前也算一輪。',
            棄卒保帥: '自己回合傳出的情報每次受他人干擾時，可指定一名其他存活角色摸' + countText(n.棄卒保帥.other) + '張牌' +
                (n.棄卒保帥.self ? '，然後自己摸' + countText(n.棄卒保帥.self) + '張牌' : '') + '。每人每輪限指定一次。略過時不摸牌。'
        };
    }
    const v124Skills = v124SkillTexts(skillNumbers);
    const v127Skills = {
        ...v116Skills,
        血染玫瑰: '自己回合摸牌前，可將一張自己的黑色手牌轉為' + advancedBlack +
            '，放到自己或其他存活角色面前。每回合限一次，不額外摸牌。收黑技能照常發動。' + v116AdvancedRemoval
    };
    const v129Skills = {
        ...v127Skills,
        速譯: '情報傳到你面前或在你面前被【調包】時，私下查看牌面。主動收下後若被他人【調包】，看完新牌可改為拒收，本回合傳遞時跳過你。每回合前兩次查看時，各指定一名有手牌的其他存活角色，隨機抽取他的一張手牌。可以抽走最後一張。',
        愛情: '每回合佈局時限一次。可替自己或他人燒毀一張黑情報（含進階），或選四張手牌交給一名能收下四張的其他存活角色，再自己摸四張牌。'
    };
    delete v129Skills.傳譯;
    const maWithoutUnyielding = version => version >= 136 && version < 138;
    const unyieldingDrawForVersion = (version = Infinity) => version === 124 || maWithoutUnyielding(version) ? 0 :
        (version >= 130 && version < 133) || (version >= 103 && version < 110) ? 3 : 2;
    const unyieldingDrawText = version => '摸' + countText(unyieldingDrawForVersion(version)) + '張牌';
    const v130Skills = { ...v129Skills, 不屈: v103Skills.不屈 };
    const v133Skills = {
        ...v130Skills,
        英雄本色: '收到普通或進階黑情報時，可在另一名存活角色面前放一張黑情報，不消耗手牌。即使因此陣亡也可反擊。' +
            '【真偽莫辨】分到的黑情報不能反擊，當作文本傳來的黑情報仍可反擊。' + advancedAutoBurn,
        不屈: '收到黑情報後若仍存活，自動' + unyieldingDrawText(133) + '。【真偽莫辨】分到的黑情報也算。【擊殺】追加的黑情報不算收黑。'
    };
    const v136Skills = {
        ...v133Skills,
        鬼手: '每局一次。佈局時，可將一張手牌放入另一名存活角色的情報區。',
        英雄本色: '收黑時（含【真偽莫辨】），可給另一人一張黑情報。因第三黑陣亡也可反擊。摸牌前自動燒黑。'
    };
    delete v136Skills.不屈;
    const v138Skills = { ...v136Skills, 不屈: '收到黑情報後若仍存活，自動摸兩張牌。' };
    const v140Skills = {
        ...v138Skills,
        擊殺: '有人收到普通或進階黑情報時，若因第三張黑情報陣亡，你改摸兩張牌。若收件人仍存活，包括被【狙擊】救下，你可在他面前追加一張普通黑情報。' + killAdditionRule,
        英雄: '收到普通或進階黑情報後若仍存活，可指定一名存活角色摸六張牌，你再摸三張牌。選自己共摸九張牌。' + advancedAutoBurn
    };
    const v145Skills = {
        ...v140Skills,
        英雄: '收到普通或進階黑情報後若仍存活，可指定一名其他存活角色摸六張牌，你再摸三張牌。' + advancedAutoBurn
    };
    const v146Skills = {
        ...v145Skills,
        妙手: '摸牌前，可隨機抽取他人一張手牌。可抽走最後一張。',
        偷天: '摸牌前，可拿他人一張真情報當手牌，或燒毀自己一張普通黑情報。每輪都可選同一人。'
    };
    // The two placed blacks say what still removes them under the v124 limits.
    const v124Faces = v116Faces.map(c => c.advanced ? { ...c, shortRule: '收黑與陣亡技能照常發動。可用一次【愛情】' +
        (skillNumbers.狙擊.game >= 2 ? '或兩次【狙擊】' : '') + '燒毀，【偷天】和【不屈】不能燒毀。' } :
        c.sniperOnly ? { ...c, shortRule: '追加不算收黑。陣亡技能照常發動。之後視為普通黑情報。' } : c);
    const handLimit = 24, endTurnHandLimit = 8;
    const roundLimitForVersion = (version = Infinity) => version >= 124 ? 9 : 6;
    const soyTurnDraw = version => version >= 120 ? 3 : version >= 118 ? 4 : null;
    const handLimitForVersion = (version = Infinity) => version < 5 ? Infinity : version < 36 ? 6 : version < 118 ? 8 : handLimit;
    const handLimitLabel = limit => ({ 6: '六張', 8: '八張', 24: '二十四張' })[limit];
    const victoryThreshold = (hero, version) => hero === '線報員' && version < 35 ? 2 : 3;
    const colorLabel = (c) => ({ 紅: '紅情報', 藍: '藍情報', 黑: '黑情報' })[c] || c;
    const unknownColor = '顏色未知';
    const bladeOrderLabels = { seal: '下達密令', unlocked: '照常傳出（可拒收）' };
    const intelNature = (color) => color ? colorLabel(color) + (color === '黑' ? '（假情報）' : '（真情報）') : unknownColor;
    function directSendVisibility(skill, version) {
        if (skill === '換日') return '【換日】會公開顏色，所有人都知道這是黑情報。';
        if (skill === '亮劍' && version >= 26) return '情報蓋著傳，以己方顏色結算，全程無法被【調包】。';
        if (skill === '亮劍' && version >= 12) return '情報蓋著傳，以你所屬陣營的顏色結算。';
        return '發出時只有你知道情報顏色，收件人看不到。';
    }
    function originalIntelText(visibleCard, publicColor) {
        if (visibleCard) return intelNature(visibleCard.color) + '【' + (visibleCard.probeTitle || visibleCard.name) + '】';
        return intelNature(publicColor);
    }
    function swapEffect(visibleCard, publicColor, replacementColor, recipient, canReconsider = false) {
        return '原情報：' + originalIntelText(visibleCard, publicColor) + ' → 換入你的' +
            colorLabel(replacementColor) + '，' + (canReconsider ? recipient + '可查看後改為拒收' : '仍由' + recipient + '待收');
    }
    function contestRestriction(action, tr, seat, holderLocked) {
        if (tr.interceptOnly && (action === '調虎離山' || action === '調包')) return '【密令】傳出的情報只能用【截獲】接手';
        if (action === '調包' && tr.protectedFromSwap) return '【亮劍】傳出的情報無法被【調包】';
        if (action === '調包' && tr.swappedBy != null) return '這份情報已被調包過';
        if (action === '截獲') {
            if (tr.sender === seat) return '不能截獲自己發出的情報';
            if (tr.holder === seat) return '你已是收件人';
        }
        if (action === '調虎離山') {
            if (tr.holder === seat) return '不能跳過自己';
            if (tr.holder === tr.sender) return '不能跳過發報者';
            if (holderLocked) return '不能跳過被鎖定的收件人';
        }
        return '';
    }
    const intelCountChange = (name, count) => name + '：' + count.color + ' ' + count.before + ' → ' + count.after +
        (count.consequence ? '（' + count.consequence + '）' : '');

    const exported = {
        draftBalanceForVersion, splitsMaRose, maRoseTeam, hasMaRosePair,
        classicSkillVersion, roseUsesHand, skillNumbers: skillNumbersForVersion(), skillNumbersForVersion, useLimit,
        unyieldingDrawForVersion, unyieldingDrawText, zhenweiBlocksCounter,
        missionForHero, usesMixedIntelMission, soyIntelGoal, roseEnergyCost,
        soyMissionRule: '兩名打醬油 BOT 彼此不相認，各自執行角色的機密任務。達成後不公布，牌局繼續，改為阻止紅藍雙方集滿第三張情報。只有紅、藍方能獲勝。',
        soySharedMissionRule: '兩名打醬油 BOT 彼此不相認，任務都是讓自己面前的紅、藍情報合計至少 ' + soyIntelGoal +
            ' 張。達成後不公布，牌局繼續，改為阻止紅藍雙方集滿第三張情報。只有紅、藍方能獲勝。',
        soyTeamRule: '兩名打醬油 BOT 同隊，開局各自只知道自己的身分。每人以自己面前紅、藍情報各 5 張且黑情報少於 3 張為目標。達標後牌局繼續，只有紅、藍方能獲勝。',
        handLimit, endTurnHandLimit, handLimitForVersion, handLimitLabel, roundLimit: roundLimitForVersion(), roundLimitForVersion, soyTurnDraw,
        perfumeDraws, perfumeDrawsForVersion, perfumeTurnDraw,
        blackReceiptBurnHint, roseTurnBurnRule, advancedBlack, advancedTag, inheritedQuickDecryptRule,
        advancedTurnBurnRule: '摸牌前若面前有' + advancedBlack + '，累計一次。每滿兩次，另燒最早的一張' + advancedBlack +
            '。面前已無' + advancedBlack + '時，次數歸零。',
        unknownColor,
        bladeOrderLabels,
        contestRestriction,
        camps,
        campColors,
        roles,
        sixSeatRoles,
        phases,
        actionDescriptions: v146Descriptions,
        actionDescriptionsForVersion: (version = Infinity) => version >= 146 ? v146Descriptions :
            version < 80 ? v32Descriptions : version < 83 ? v80Descriptions : version < 94 ? v83Descriptions :
            version < 101 ? v94Descriptions : zhenweiBlocksCounter(version) ? v133Descriptions : actionDescriptions,
        probeDistribution,
        actionTimings,
        deliveryMeta,
        probeKinds,
        cards: cardsForVersion(),
        cardsForVersion,
        facesForVersion: (version = Infinity) => version >= 146 ? v146Faces : version >= 140 ? v140Faces : version >= 136 ? v136Faces : version >= 134 ? v134Faces : version >= 133 ? v133Faces :
            version >= 132 ? v132Faces : version >= 128 ? v128Faces : classicSkillVersion(version) >= 124 ? v124Faces :
            version >= 116 ? v116Faces : version >= 110 ? v110Faces : version >= 107 ? v107Faces : version >= 102 ? v102Faces : version >= 101 ? v101Faces : version >= 100 ? v100Faces : version >= 99 ? v99Faces : version >= 98 ? v98Faces : version >= 97 ? v97Faces : version >= 95 ? v95Faces : version >= 94 ? v94Faces : version >= 89 ? v89Faces : version >= 83 ? v83Faces : version >= 80 ? v80Faces : version >= 77 ? v77Faces : version >= 59 ? v59Faces : version >= 53 ? v53Faces : version >= 49 ? v49Faces : version >= 32 ? v32Faces : version >= 31 ? v31Faces : version >= 27 ? v27Faces : version >= 16 ? intelFaces : version === 15 ? v15IntelFaces :
            version === 14 ? sixSeatFaces : version >= 12 ? v13IntelFaces : cardsForVersion(version),
        bladeFace: (id, color) => bladeFaces.get(id)[color],
        appendIntelCopy,
        victoryThreshold,
        blackMarkers,
        killMarkers,
        roseMarkers,
        agents: v129Agents,
        heroes: byName,
        humanOnlyClassicHeroes,
        factionOnlyBotHeroes,
        canDraftHero,
        heroesForVersion: bySkillVersion((version, rulesVersion) => maWithoutUnyielding(rulesVersion) ? v136Heroes : rulesVersion >= 129 ? byName : rulesVersion >= 127 ? v127Heroes :
            version < 7 ? previousHeroes : version < 12 ? v11Heroes : version < 16 ? v12Heroes :
            version < 26 ? v16Heroes : version < 27 ? v26Heroes : version < 33 ? v32Heroes : version < 38 ? v37Heroes : version < 56 ? v55Heroes :
            version < 59 ? v58Heroes : version < 61 ? v60Heroes : version < 88 ? v61Heroes : version < 95 ? v88Heroes : version < 97 ? v95Heroes :
            version < 101 ? v97Heroes : version === 101 ? v101Heroes : version < 107 ? v102Heroes : version < 110 ? v107Heroes : version < 124 ? v110Heroes : v124Heroes),
        skills: v146Skills,
        skillsForVersion: bySkillVersion((version, rulesVersion) => rulesVersion >= 146 ? v146Skills :
            rulesVersion >= 145 ? v145Skills : rulesVersion >= 140 ? v140Skills :
            rulesVersion >= 138 ? v138Skills : rulesVersion >= 136 ? v136Skills : rulesVersion >= 133 ? v133Skills :
            rulesVersion >= 130 ? v130Skills : rulesVersion >= 129 ? v129Skills : rulesVersion >= 127 ? v127Skills :
            version < 5 ? previousSkills : version < 7 ? lockedSkills : version < 12 ? v11Skills :
            version === 12 ? v12Skills : version === 13 ? v13Skills : version < 16 ? v14Skills : version === 16 ? v16Skills :
            version === 17 ? v17Skills : version < 20 ? v19Skills : version < 22 ? v21Skills : version < 26 ? v22Skills :
            version < 27 ? v26Skills : version < 28 ? v27Skills : version < 31 ? v28Skills : version < 32 ? v31Skills :
            version < 33 ? v32Skills : version < 35 ? v33Skills : version < 36 ? v35Skills : version < 38 ? v36Skills :
            version < 41 ? v40Skills : version < 42 ? v41Skills : version < 43 ? v42Skills : version < 45 ? v43Skills :
            version < 46 ? v45Skills : version < 49 ? v46Skills : version < 51 ? v49Skills : version < 53 ? v51Skills : version < 56 ? v55Skills :
            version < 59 ? v58Skills : version < 60 ? v59Skills : version < 61 ? v60Skills : version < 62 ? v61Skills :
            version < 63 ? v62Skills : version < 72 ? v63Skills : version < 73 ? v72Skills : version < 74 ? v73Skills :
            version < 75 ? v74Skills : version < 77 ? v75Skills : version < 78 ? v77Skills : version < 80 ? v78Skills :
            version < 81 ? v80Skills : version < 83 ? v81Skills : version < 88 ? v83Skills : version < 89 ? v88Skills :
            version < 94 ? v89Skills : version < 95 ? v94Skills : version < 96 ? v95Skills : version < 97 ? v96Skills : version < 98 ? v97Skills :
            version < 99 ? v98Skills : version < 101 ? v99Skills : version === 101 ? v101Skills : version === 102 ? v102Skills :
            version < 107 ? v103Skills : version === 107 ? v107Skills : version === 108 ? v108Skills : version === 109 ? v109Skills :
            version < 116 ? v110Skills : version < 117 ? v116Skills : version < 123 ? v117Skills : version < 124 ? v123Skills : v124Skills),
        legacy: {
            cards: fiveSeatCards,
            roles: ['潛伏戰線', '潛伏戰線', '軍情處', '軍情處', '打醬油'],
            secretMissions
        },
        colorLabel,
        intelNature,
        directSendVisibility,
        originalIntelText,
        swapEffect,
        intelCountChange
    };
    if (typeof module === 'object') module.exports = exported;
    else window.FengshengData = exported;
})();

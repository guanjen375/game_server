importScripts('gongzhu-ai.js');

self.onmessage = ({ data: { ticket, seed, view } }) => {
    const analysis = {};
    const card = GongZhuAI.choose(view, analysis, GongZhuAI.randomFrom(seed));
    self.postMessage({ ticket, card: card.id, samples: analysis.deals });
};

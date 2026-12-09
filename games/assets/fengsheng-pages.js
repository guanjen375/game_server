// Long reports and choices use fixed-size CSS columns. A page turn moves a whole
// column into view, so text, form controls and card rows keep their normal size.
class FengshengPages {
    constructor(content, label) {
        this.content = content;
        this.panel = document.createElement('div');
        this.panel.className = 'page-panel';
        this.window = document.createElement('div');
        this.window.className = 'page-window';
        this.flow = document.createElement('div');
        this.flow.className = 'page-flow';
        this.nav = document.createElement('nav');
        this.nav.className = 'page-nav';
        this.nav.setAttribute('aria-label', label + '分頁');
        this.nav.hidden = true;
        this.nav.innerHTML = '<button type="button" data-prev>上一頁</button><span aria-live="polite"></span><button type="button" data-next>下一頁</button>';
        this.status = this.nav.querySelector('span');
        if (content.id === 'history') {
            this.jump = document.createElement('input');
            this.jump.type = 'number';
            this.jump.min = 1;
            this.jump.setAttribute('aria-label', '戰報頁碼');
            this.jump.onchange = () => {
                this.show((this.jump.valueAsNumber || 1) - 1);
                this.jump.value = this.page + 1;
            };
            this.jump.onkeydown = e => { if (e.key === 'Enter') this.jump.blur(); };
            this.status.before(this.jump);
        }
        this.page = 0;
        this.total = 1;
        content.before(this.panel);
        this.panel.append(this.window, this.nav);
        this.window.append(this.flow);
        this.flow.append(content);
        this.nav.querySelector('[data-prev]').onclick = () => this.show(this.page - 1);
        this.nav.querySelector('[data-next]').onclick = () => this.show(this.page + 1);
        const scope = content.closest('dialog') || this.panel;
        scope.addEventListener('keydown', e => {
            if (this.total < 2 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
                e.target.closest('input, select, textarea')) return;
            const step = { PageUp: -1, PageDown: 1, ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (step) {
                e.preventDefault();
                this.show(this.page + step);
            }
        });
        this.flow.addEventListener('focusin', e => {
            if (this.total > 1) this.show(this.pageOf(e.target));
        });
        const queue = () => {
            if (this.frame) return;
            this.frame = requestAnimationFrame(() => { this.frame = 0; this.fit(); });
        };
        new ResizeObserver(queue).observe(this.panel);
        new MutationObserver(queue).observe(content, {
            childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden']
        });
    }

    pageOf(el) {
        return Math.floor((el.getBoundingClientRect().left - this.flow.getBoundingClientRect().left + 0.5) / this.width);
    }

    unpage() {
        this.flow.style.removeProperty('height');
        this.flow.style.removeProperty('transform');
        this.panel.classList.remove('is-paged');
    }

    overflows() {
        return this.flow.getBoundingClientRect().height > this.window.getBoundingClientRect().height + 0.5;
    }

    fit() {
        if (!this.panel.offsetWidth) return;
        const anchor = this.anchor;
        this.unpage();
        this.total = 1;
        if (this.overflows()) {
            this.panel.classList.add('is-paged');
            this.nav.hidden = false;
            // Measure after allocating navigation. Fractional column widths add up across a long report.
            const { width, height } = this.window.getBoundingClientRect();
            this.width = width;
            this.flow.style.height = height + 'px';
            this.total = Math.max(1, Math.ceil((this.flow.scrollWidth - 1) / this.width));
        }
        this.nav.hidden = this.total === 1;
        const focused = document.activeElement;
        const keep = this.content.contains(focused) ? focused : anchor;
        this.show(keep?.isConnected && this.total > 1 ? this.pageOf(keep) : this.page);
    }

    show(index) {
        this.page = Math.max(0, Math.min(Math.trunc(index), this.total - 1));
        this.flow.style.transform = this.page ? 'translateX(-' + this.page * this.width + 'px)' : '';
        this.nav.querySelector('[data-prev]').disabled = !this.page;
        this.nav.querySelector('[data-next]').disabled = this.page === this.total - 1;
        this.status.textContent = (this.jump ? '' : this.page + 1 + ' ') + '/ ' + this.total;
        if (this.jump) {
            this.jump.max = this.total;
            if (document.activeElement !== this.jump) this.jump.value = this.page + 1;
        }
        // New telegrams arrive at the top. Keep the reader on the same message
        // when looking back, and keep page one following live play.
        this.anchor = null;
        if (this.page && this.jump) {
            const rows = this.content.children;
            let start = 0, end = rows.length;
            while (start < end) {
                const mid = Math.floor((start + end) / 2);
                if (this.pageOf(rows[mid]) < this.page) start = mid + 1;
                else end = mid;
            }
            this.anchor = rows[start];
        }
    }
}

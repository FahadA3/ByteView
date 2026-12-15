// ---------------------------------------------------------------------------
// Previous / Next buttons, shared by every long list
// ---------------------------------------------------------------------------
export function setupPager(pager, changePage) {
    pager.querySelector('.pager-prev').addEventListener('click', () => changePage(-1));
    pager.querySelector('.pager-next').addEventListener('click', () => changePage(1));
}

// Keeps the page number valid when a list gets shorter
export function validPage(page, pageSize, total) {
    const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
    return Math.min(Math.max(0, page), lastPage);
}

export function showPager(pager, page, pageSize, total) {
    const first = page * pageSize + 1;
    const last = Math.min(first + pageSize - 1, total);

    pager.hidden = total <= pageSize;
    pager.querySelector('.pager-info').textContent = `${first}–${last} of ${total}`;
    pager.querySelector('.pager-prev').disabled = page === 0;
    pager.querySelector('.pager-next').disabled = last >= total;
}

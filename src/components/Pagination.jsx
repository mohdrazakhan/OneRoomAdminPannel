import './Pagination.css';

export default function Pagination({
    totalItems,
    currentPage,
    pageSize,
    onPageChange,
    onPageSizeChange,
    pageSizeOptions = [25, 50, 100],
    itemLabel = 'items',
}) {
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const safePage = Math.min(Math.max(1, currentPage), totalPages);
    const start = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
    const end = Math.min(totalItems, safePage * pageSize);

    if (totalItems === 0) return null;

    const getPageNumbers = () => {
        if (totalPages <= 5) {
            return Array.from({ length: totalPages }, (_, i) => i + 1);
        }
        const pages = [1];
        if (safePage > 3) pages.push('...');
        const from = Math.max(2, safePage - 1);
        const to = Math.min(totalPages - 1, safePage + 1);
        for (let p = from; p <= to; p++) pages.push(p);
        if (safePage < totalPages - 2) pages.push('...');
        pages.push(totalPages);
        return pages;
    };

    return (
        <div className="pg-bar">
            <div className="pg-summary">
                Showing <strong>{start}–{end}</strong> of <strong>{totalItems.toLocaleString('en-IN')}</strong> {itemLabel}
                {onPageSizeChange && (
                    <label className="pg-size-label">
                        <span>Per page</span>
                        <select
                            className="pg-size-select"
                            value={pageSize}
                            onChange={e => onPageSizeChange(Number(e.target.value))}
                        >
                            {pageSizeOptions.map(n => (
                                <option key={n} value={n}>{n}</option>
                            ))}
                        </select>
                    </label>
                )}
            </div>

            {totalPages > 1 && (
                <div className="pg-controls" role="navigation" aria-label="Pagination">
                    <button
                        type="button"
                        className="pg-btn"
                        disabled={safePage <= 1}
                        onClick={() => onPageChange(safePage - 1)}
                        aria-label="Previous page"
                    >
                        ‹ Prev
                    </button>

                    {getPageNumbers().map((p, idx) =>
                        p === '...' ? (
                            <span key={`ellipsis-${idx}`} className="pg-ellipsis">…</span>
                        ) : (
                            <button
                                key={p}
                                type="button"
                                className={`pg-btn pg-num ${p === safePage ? 'is-active' : ''}`}
                                onClick={() => onPageChange(p)}
                                aria-current={p === safePage ? 'page' : undefined}
                            >
                                {p}
                            </button>
                        )
                    )}

                    <button
                        type="button"
                        className="pg-btn"
                        disabled={safePage >= totalPages}
                        onClick={() => onPageChange(safePage + 1)}
                        aria-label="Next page"
                    >
                        Next ›
                    </button>
                </div>
            )}
        </div>
    );
}

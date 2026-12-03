// Image columns (uploaded_image, before_image) may hold a single URL,
// a comma-separated list of URLs, or (defensively) a Postgres text[] array.
export const parseImageUrls = (value) => {
    if (!value) return []
    const list = Array.isArray(value) ? value : String(value).split(",")
    return list
        .map(v => (v == null ? "" : String(v).trim()))
        .filter(v => /^https?:\/\//i.test(v))
}

import { preparePublicationURL, PUBLICATION_SANDBOX } from './sandbox-policy.js'
import { LatestTask, createAbortError, isAbortError } from './latest-task.js'
import { TWO_PAGE_LAYOUT_QUERY, VERTICAL_TWO_PAGE_LAYOUT_QUERY } from './view-policy.js'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const READER_OPEN_TIMING_EVENT = 'foliate-reader-open-timing'
const isReaderOpenTimingActive = () => globalThis.__foliateReaderOpenTimingCount > 0
const timingNow = () => globalThis.performance?.now?.() ?? Date.now()
const emitReaderOpenTiming = detail => {
    if (!isReaderOpenTimingActive()) return
    try {
        globalThis.dispatchEvent?.(new CustomEvent(READER_OPEN_TIMING_EVENT, { detail }))
    } catch {}
}
const PROGRAMMATIC_NAVIGATION_READY_TIMEOUT_MS = 1500
const SECTION_END = Symbol('section-end')
const usesRidiReaderFont = styles => Array.isArray(styles)
    && typeof styles[1] === 'string'
    && styles[1].includes('font-family: "RIDIBatang"')

const waitForPromise = (promise, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(createAbortError())
    const abort = () => reject(createAbortError())
    signal?.addEventListener('abort', abort, { once: true })
    Promise.resolve(promise).then(value => {
        signal?.removeEventListener('abort', abort)
        resolve(value)
    }, error => {
        signal?.removeEventListener('abort', abort)
        reject(error)
    })
})

const waitForFrame = (win, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(createAbortError())
    const abort = () => {
        win.cancelAnimationFrame(frame)
        reject(createAbortError())
    }
    const frame = win.requestAnimationFrame(() => {
        signal?.removeEventListener('abort', abort)
        resolve()
    })
    signal?.addEventListener('abort', abort, { once: true })
})

const waitForImage = (image, signal) => {
    if (image.complete) return Promise.resolve()
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            image.removeEventListener('load', finish)
            image.removeEventListener('error', finish)
            signal?.removeEventListener('abort', abort)
        }
        const finish = () => {
            cleanup()
            resolve()
        }
        const abort = () => {
            cleanup()
            reject(createAbortError())
        }
        image.addEventListener('load', finish, { once: true })
        image.addEventListener('error', finish, { once: true })
        signal?.addEventListener('abort', abort, { once: true })
    })
}

const debounce = (f, wait, immediate) => {
    let timeout
    return (...args) => {
        const later = () => {
            timeout = null
            if (!immediate) f(...args)
        }
        const callNow = immediate && !timeout
        if (timeout) clearTimeout(timeout)
        timeout = setTimeout(later, wait)
        if (callNow) f(...args)
    }
}

const lerp = (min, max, x) => x * (max - min) + min
const easeOutQuad = x => 1 - (1 - x) * (1 - x)
const animate = (a, b, duration, ease, render) => new Promise(resolve => {
    let start
    const step = now => {
        if (document.hidden) {
            render(lerp(a, b, 1))
            return resolve()
        }
        start ??= now
        const fraction = Math.min(1, (now - start) / duration)
        render(lerp(a, b, ease(fraction)))
        if (fraction < 1) requestAnimationFrame(step)
        else resolve()
    }
    if (document.hidden) {
        render(lerp(a, b, 1))
        return resolve()
    }
    requestAnimationFrame(step)
})

const normalizeSingleImageSVG = (data, type) => {
    if (type !== 'application/xhtml+xml' && type !== 'text/html') return data

    const doc = new DOMParser().parseFromString(data, type)
    if (doc.querySelector('parsererror')) return data

    let changed = false
    for (const svg of doc.querySelectorAll('svg')) {
        if (svg.hasAttribute('viewBox') || svg.hasAttribute('width') || svg.hasAttribute('height')) continue

        const elementChildren = Array.from(svg.children)
        if (elementChildren.length !== 1) continue

        const image = elementChildren[0]
        if (image.localName !== 'image') continue

        const href = image.getAttribute('href') || image.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
        if (!href) continue

        const img = type === 'text/html'
            ? doc.createElement('img')
            : doc.createElementNS(doc.documentElement.namespaceURI, 'img')
        img.setAttribute('src', href)
        img.setAttribute('alt', image.getAttribute('alt') || '')
        svg.replaceWith(img)
        changed = true
    }

    return changed ? new XMLSerializer().serializeToString(doc) : data
}

// collapsed range doesn't return client rects sometimes (or always?)
// try make get a non-collapsed range or element
const uncollapse = range => {
    if (!range?.collapsed) return range
    const { endOffset, endContainer } = range
    if (endContainer.nodeType === 1) {
        const node = endContainer.childNodes[endOffset]
        if (node?.nodeType === 1) return node
        return endContainer
    }
    if (endOffset + 1 < endContainer.length) range.setEnd(endContainer, endOffset + 1)
    else if (endOffset > 1) range.setStart(endContainer, endOffset - 1)
    else return endContainer.parentNode
    return range
}

const makeRange = (doc, node, start, end = start) => {
    const range = doc.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    return range
}

// use binary search to find an offset value in a text node
const bisectNode = (doc, node, cb, start = 0, end = node.nodeValue.length) => {
    if (end - start === 1) {
        const result = cb(makeRange(doc, node, start), makeRange(doc, node, end))
        return result < 0 ? start : end
    }
    const mid = Math.floor(start + (end - start) / 2)
    const result = cb(makeRange(doc, node, start, mid), makeRange(doc, node, mid, end))
    return result < 0 ? bisectNode(doc, node, cb, start, mid)
        : result > 0 ? bisectNode(doc, node, cb, mid, end) : mid
}

const { SHOW_ELEMENT, SHOW_TEXT, SHOW_CDATA_SECTION,
    FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP } = NodeFilter

const filter = SHOW_ELEMENT | SHOW_TEXT | SHOW_CDATA_SECTION

// needed cause there seems to be a bug in `getBoundingClientRect()` in Firefox
// where it fails to include rects that have zero width and non-zero height
// (CSSOM spec says "rectangles [...] of which the height or width is not zero")
// which makes the visible range include an extra space at column boundaries
const getBoundingClientRect = target => {
    let top = Infinity, right = -Infinity, left = Infinity, bottom = -Infinity
    for (const rect of target.getClientRects()) {
        left = Math.min(left, rect.left)
        top = Math.min(top, rect.top)
        right = Math.max(right, rect.right)
        bottom = Math.max(bottom, rect.bottom)
    }
    return new DOMRect(left, top, right - left, bottom - top)
}

const getVisibleRange = (doc, start, end, mapRect) => {
    // first get all visible nodes
    const acceptNode = node => {
        const name = node.localName?.toLowerCase()
        // ignore all scripts, styles, and their children
        if (name === 'script' || name === 'style') return FILTER_REJECT
        if (node.nodeType === 1) {
            const { left, right } = mapRect(node.getBoundingClientRect())
            // no need to check child nodes if it's completely out of view
            if (right < start || left > end) return FILTER_REJECT
            // elements must be completely in view to be considered visible
            // because you can't specify offsets for elements
            if (left >= start && right <= end) return FILTER_ACCEPT
            // TODO: it should probably allow elements that do not contain text
            // because they can exceed the whole viewport in both directions
            // especially in scrolled mode
        } else {
            // ignore empty text nodes
            if (!node.nodeValue?.trim()) return FILTER_SKIP
            // create range to get rect
            const range = doc.createRange()
            range.selectNodeContents(node)
            const { left, right } = mapRect(range.getBoundingClientRect())
            // it's visible if any part of it is in view
            if (right >= start && left <= end) return FILTER_ACCEPT
        }
        return FILTER_SKIP
    }
    const walker = doc.createTreeWalker(doc.body, filter, { acceptNode })
    const nodes = []
    for (let node = walker.nextNode(); node; node = walker.nextNode())
        nodes.push(node)

    // we're only interested in the first and last visible nodes
    const from = nodes[0] ?? doc.body
    const to = nodes[nodes.length - 1] ?? from

    // find the offset at which visibility changes
    const startOffset = from.nodeType === 1 ? 0
        : bisectNode(doc, from, (a, b) => {
            const p = mapRect(getBoundingClientRect(a))
            const q = mapRect(getBoundingClientRect(b))
            if (p.right < start && q.left > start) return 0
            return q.left > start ? -1 : 1
        })
    const endOffset = to.nodeType === 1 ? 0
        : bisectNode(doc, to, (a, b) => {
            const p = mapRect(getBoundingClientRect(a))
            const q = mapRect(getBoundingClientRect(b))
            if (p.right < end && q.left > end) return 0
            return q.left > end ? -1 : 1
        })

    const range = doc.createRange()
    range.setStart(from, startOffset)
    range.setEnd(to, endOffset)
    return range
}

const selectionIsBackward = sel => {
    const range = document.createRange()
    range.setStart(sel.anchorNode, sel.anchorOffset)
    range.setEnd(sel.focusNode, sel.focusOffset)
    return range.collapsed
}

const hasActiveTextSelection = event => {
    const target = event?.target
    const doc = target?.nodeType === Node.DOCUMENT_NODE ? target : target?.ownerDocument
    const selection = doc?.getSelection?.()
    return Boolean(selection?.rangeCount && !selection.isCollapsed)
}

const setSelectionTo = (target, collapse) => {
    let range
    if (target.startContainer) range = target.cloneRange()
    else if (target.nodeType) {
        range = document.createRange()
        range.selectNode(target)
    }
    if (range) {
        const sel = range.startContainer.ownerDocument.defaultView.getSelection()
        if (sel) {
            sel.removeAllRanges()
            if (collapse === -1) range.collapse(true)
            else if (collapse === 1) range.collapse()
            sel.addRange(range)
        }
    }
}

const getDirection = doc => {
    const { defaultView } = doc
    const { writingMode, direction } = defaultView.getComputedStyle(doc.body)
    const vertical = writingMode === 'vertical-rl'
        || writingMode === 'vertical-lr'
    const rtl = doc.body.dir === 'rtl'
        || direction === 'rtl'
        || doc.documentElement.dir === 'rtl'
    return { vertical, rtl }
}

const getBackground = doc => {
    const bodyStyle = doc.defaultView.getComputedStyle(doc.body)
    return bodyStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
        && bodyStyle.backgroundImage === 'none'
        ? doc.defaultView.getComputedStyle(doc.documentElement).background
        : bodyStyle.background
}

const makeMarginals = (length, part) => Array.from({ length }, () => {
    const div = document.createElement('div')
    const child = document.createElement('div')
    div.append(child)
    child.setAttribute('part', part)
    return div
})

const setStylesImportant = (el, styles) => {
    const { style } = el
    for (const [k, v] of Object.entries(styles)) style.setProperty(k, v, 'important')
}

class View {
    #observer = new ResizeObserver(() => this.expand())
    #element = document.createElement('div')
    #iframe = document.createElement('iframe')
    #contentRange = document.createRange()
    #overlayer
    #vertical = false
    #rtl = false
    #column = true
    #size
    #layout = {}
    #publicationURL
    constructor({ container, onExpand }) {
        this.container = container
        this.onExpand = onExpand
        this.#iframe.setAttribute('part', 'filter')
        this.#element.append(this.#iframe)
        Object.assign(this.#element.style, {
            boxSizing: 'content-box',
            position: 'relative',
            overflow: 'hidden',
            flex: '0 0 auto',
            width: '100%', height: '100%',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
        })
        Object.assign(this.#iframe.style, {
            overflow: 'hidden',
            border: '0',
            display: 'none',
            width: '100%', height: '100%',
        })
        this.#iframe.setAttribute('sandbox', PUBLICATION_SANDBOX)
        this.#iframe.setAttribute('scrolling', 'no')
    }
    get element() {
        return this.#element
    }
    get document() {
        return this.#iframe.contentDocument
    }
    async load(src, afterLoad, beforeRender, signal) {
        if (typeof src !== 'string') throw new Error(`${src} is not string`)
        const publicationURL = await preparePublicationURL(src, signal)
        this.#publicationURL?.revoke()
        this.#publicationURL = publicationURL
        return new Promise((resolve, reject) => {
            const abort = () => {
                this.#iframe.removeEventListener('load', handleLoad)
                if (this.#publicationURL === publicationURL) this.#publicationURL = null
                publicationURL.revoke()
                reject(createAbortError())
            }
            const handleLoad = () => {
                if (signal?.aborted) return abort()
                const doc = this.document
                afterLoad?.(doc)

                // it needs to be visible for Firefox to get computed style
                this.#iframe.style.display = 'block'
                const { vertical, rtl } = getDirection(doc)
                const background = getBackground(doc)
                this.#iframe.style.display = 'none'

                this.#vertical = vertical
                this.#rtl = rtl

                this.#contentRange.selectNodeContents(doc.body)
                const layout = beforeRender?.({ vertical, rtl, background })
                this.#iframe.style.display = 'block'
                this.render(layout)
                // Resolve the initial column geometry before the caller applies
                // an end-of-section anchor. Waiting only for ResizeObserver can
                // leave `pages` at the two sentinel pages, which maps fraction
                // 1 back to the beginning when navigating to a previous section.
                this.expand()
                this.#observer.observe(doc.body)

                // the resize observer above doesn't work in Firefox
                // (see https://bugzilla.mozilla.org/show_bug.cgi?id=1832939)
                // until the bug is fixed we can at least account for font load
                doc.fonts.ready.then(() => this.expand())

                signal?.removeEventListener('abort', abort)
                resolve()
            }
            signal?.addEventListener('abort', abort, { once: true })
            this.#iframe.addEventListener('load', handleLoad, { once: true })
            this.#iframe.src = publicationURL.url
        })
    }
    render(layout) {
        if (!layout) return
        this.#column = layout.flow !== 'scrolled'
        this.#layout = layout
        if (this.#column) this.columnize(layout)
        else this.scrolled(layout)
    }
    scrolled({ gap, outsidePadding, columnWidth }) {
        const vertical = this.#vertical
        const doc = this.document
        setStylesImportant(doc.documentElement, {
            'box-sizing': 'border-box',
            'padding': vertical ? `${gap}px 0` : `0 ${outsidePadding}px`,
            'column-width': 'auto',
            'height': 'auto',
            'width': 'auto',
        })
        setStylesImportant(doc.body, {
            [vertical ? 'max-height' : 'max-width']: `${columnWidth}px`,
            'margin': 'auto',
        })
        this.setImageSize()
        this.expand()
    }
    columnize({ width, height, gap, outsidePadding, columnWidth }) {
        const vertical = this.#vertical
        this.#size = vertical ? height : width

        const doc = this.document
        setStylesImportant(doc.documentElement, {
            'box-sizing': 'border-box',
            'column-width': `${Math.trunc(columnWidth)}px`,
            'column-gap': `${gap}px`,
            'column-fill': 'auto',
            ...(vertical
                ? { 'width': `${width}px` }
                : { 'height': `${height}px` }),
            'padding': vertical ? `${gap / 2}px 0` : `0 ${outsidePadding}px`,
            'overflow': 'hidden',
            // force wrap long words
            'overflow-wrap': 'break-word',
            // reset some potentially problematic props
            'position': 'static', 'border': '0', 'margin': '0',
            'max-height': 'none', 'max-width': 'none',
            'min-height': 'none', 'min-width': 'none',
            // fix glyph clipping in WebKit
            '-webkit-line-box-contain': 'block glyphs replaced',
        })
        setStylesImportant(doc.body, {
            'max-height': 'none',
            'max-width': 'none',
            'margin': '0',
        })
        this.setImageSize()
        this.expand()
    }
    setImageSize() {
        const { width, height, margin } = this.#layout
        const vertical = this.#vertical
        const doc = this.document
        for (const el of doc.body.querySelectorAll('img, svg, video')) {
            // preserve max size if they are already set
            const { maxHeight, maxWidth } = doc.defaultView.getComputedStyle(el)
            setStylesImportant(el, {
                'max-height': vertical
                    ? (maxHeight !== 'none' && maxHeight !== '0px' ? maxHeight : '100%')
                    : `${height - margin * 2}px`,
                'max-width': vertical
                    ? `${width - margin * 2}px`
                    : (maxWidth !== 'none' && maxWidth !== '0px' ? maxWidth : '100%'),
                'object-fit': 'contain',
                'page-break-inside': 'avoid',
                'break-inside': 'avoid',
                'box-sizing': 'border-box',
            })
        }
    }
    expand(collectTiming = false) {
        const expandStartedAt = collectTiming ? timingNow() : 0
        let contentRangeRectMs
        let rootRectMs
        // Font readiness and ResizeObserver callbacks may outlive the iframe.
        const documentElement = this.document?.documentElement
        if (!documentElement) return
        if (this.#column) {
            const side = this.#vertical ? 'height' : 'width'
            const otherSide = this.#vertical ? 'width' : 'height'
            let rectStartedAt = collectTiming ? timingNow() : 0
            const contentRect = this.#contentRange.getBoundingClientRect()
            if (collectTiming) contentRangeRectMs = timingNow() - rectStartedAt
            rectStartedAt = collectTiming ? timingNow() : 0
            const rootRect = documentElement.getBoundingClientRect()
            if (collectTiming) rootRectMs = timingNow() - rectStartedAt
            // offset caused by column break at the start of the page
            // which seem to be supported only by WebKit and only for horizontal writing
            const contentStart = this.#vertical ? 0
                : this.#rtl ? rootRect.right - contentRect.right : contentRect.left - rootRect.left
            const contentSize = contentStart + contentRect[side]
            const pageCount = Math.ceil(contentSize / this.#size)
            const expandedSize = pageCount * this.#size
            this.#element.style.padding = '0'
            this.#iframe.style[side] = `${expandedSize}px`
            this.#element.style[side] = `${expandedSize + this.#size * 2}px`
            this.#iframe.style[otherSide] = '100%'
            this.#element.style[otherSide] = '100%'
            documentElement.style[side] = `${this.#size}px`
            if (this.#overlayer) {
                this.#overlayer.element.style.margin = '0'
                this.#overlayer.element.style.left = this.#vertical ? '0' : `${this.#size}px`
                this.#overlayer.element.style.top = this.#vertical ? `${this.#size}px` : '0'
                this.#overlayer.element.style[side] = `${expandedSize}px`
                // Flow switches swap the active expansion axis. Reset the
                // inactive dimension so a paginated overlay width cannot keep
                // the scrolled container horizontally overflowed.
                this.#overlayer.element.style[otherSide] = '100%'
                this.#overlayer.redraw()
            }
        } else {
            const side = this.#vertical ? 'width' : 'height'
            const otherSide = this.#vertical ? 'height' : 'width'
            const contentSize = documentElement.getBoundingClientRect()[side]
            const expandedSize = contentSize
            const { margin } = this.#layout
            const padding = this.#vertical ? `0 ${margin}px` : `${margin}px 0`
            this.#element.style.padding = padding
            this.#iframe.style[side] = `${expandedSize}px`
            this.#element.style[side] = `${expandedSize}px`
            this.#iframe.style[otherSide] = '100%'
            this.#element.style[otherSide] = '100%'
            if (this.#overlayer) {
                this.#overlayer.element.style.margin = padding
                this.#overlayer.element.style.left = '0'
                this.#overlayer.element.style.top = '0'
                this.#overlayer.element.style[side] = `${expandedSize}px`
                this.#overlayer.element.style[otherSide] = '100%'
                this.#overlayer.redraw()
            }
        }
        this.onExpand()
        if (collectTiming) return {
            durationMs: timingNow() - expandStartedAt,
            contentRangeRectMs,
            rootRectMs,
        }
    }
    async waitForPagination(signal) {
        if (!this.#column) return
        const doc = this.document
        const win = this.container?.ownerDocument?.defaultView ?? globalThis
        const images = Array.from(doc.images)
        for (const image of images) image.loading = 'eager'
        await Promise.all([
            waitForPromise(doc.fonts?.ready ?? Promise.resolve(), signal),
            ...images.map(image => waitForImage(image, signal)),
        ])
        if (signal?.aborted) throw createAbortError()
        // Style, font and replaced-element metrics can land on separate layout
        // frames. Expand through consecutive frames before the paginator reads
        // the final page count.
        for (let i = 0; i < 3; i++) {
            await waitForFrame(win, signal)
            this.expand()
        }
    }
    async waitForReaderFont(fontFamily, signal) {
        if (!this.#column || !fontFamily || !this.document.fonts?.load) return
        const collectTiming = isReaderOpenTimingActive()
        let startedAt = collectTiming ? timingNow() : 0
        await waitForPromise(
            this.document.fonts.load(`16px "${fontFamily}"`),
            signal,
        )
        const fontLoadMs = collectTiming ? timingNow() - startedAt : undefined
        startedAt = collectTiming ? timingNow() : 0
        // A staging publication iframe is intentionally visibility:hidden until
        // its final pagination is ready. iPad WebKit can throttle rAF in that
        // hidden subframe for ~10 seconds, so wait on the visible renderer realm
        // instead; expand() below synchronously resolves the publication layout.
        const win = this.container?.ownerDocument?.defaultView ?? globalThis
        await waitForFrame(win, signal)
        const frameWaitMs = collectTiming ? timingNow() - startedAt : undefined
        const expandTiming = this.expand(collectTiming)
        if (!collectTiming) return
        return {
            fontLoadMs,
            frameWaitMs,
            expandMs: expandTiming?.durationMs,
            contentRangeRectMs: expandTiming?.contentRangeRectMs,
            rootRectMs: expandTiming?.rootRectMs,
        }
    }
    set overlayer(overlayer) {
        this.#overlayer = overlayer
        this.#element.append(overlayer.element)
    }
    get overlayer() {
        return this.#overlayer
    }
    destroy() {
        this.#observer.disconnect()
        this.#publicationURL?.revoke()
        this.#publicationURL = null
    }
}

// NOTE: everything here assumes the so-called "negative scroll type" for RTL
export class Paginator extends HTMLElement {
    static observedAttributes = [
        'flow', 'gap', 'margin', 'outside-margin',
        'max-inline-size', 'max-block-size', 'max-column-count',
    ]
    #root = this.attachShadow({ mode: 'closed' })
    #observer = new ResizeObserver(() => this.render())
    #top
    #background
    #container
    #header
    #footer
    #view
    #vertical = false
    #rtl = false
    #margin = 0
    #index = -1
    #anchor = 0 // anchor view to a fraction (0-1), Range, or Element
    #justAnchored = false
    #locked = false // while true, prevent any further navigation
    #styles
    #readerBackground
    #styleMap = new WeakMap()
    #mediaQuery = matchMedia('(prefers-color-scheme: dark)')
    #mediaQueryListener
    #scrollBounds
    #touchState
    #touchScrolled
    #touchStartListener = this.#onTouchStart.bind(this)
    #touchMoveListener = this.#onTouchMove.bind(this)
    #touchEndListener = this.#onTouchEnd.bind(this)
    #lastVisibleRange
    #navigation = new LatestTask()
    #navigationContext = null
    #pendingNavigationSource = null
    #sectionTransitionCount = 0
    constructor() {
        super()
        this.#root.innerHTML = `<style>
        :host {
            display: block;
            container-type: size;
        }
        :host, #top {
            box-sizing: border-box;
            position: relative;
            overflow: hidden;
            width: 100%;
            height: 100%;
        }
        #top {
            --_gap: 7%;
            --_margin: 48px;
            --_max-inline-size: 720px;
            --_max-block-size: 1440px;
            --_max-column-count: 2;
            --_max-column-count-portrait: 1;
            --_max-column-count-spread: var(--_max-column-count-portrait);
            --_half-gap: calc(var(--_gap) / 2);
            --_max-width: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
            --_max-height: var(--_max-block-size);
            display: grid;
            grid-template-columns:
                minmax(var(--_outside-track, var(--_half-gap)), 1fr)
                0px
                minmax(0, var(--_max-width))
                0px
                minmax(var(--_outside-track, var(--_half-gap)), 1fr);
            grid-template-rows:
                minmax(var(--_margin), 1fr)
                minmax(0, var(--_max-height))
                minmax(var(--_margin), 1fr);
            &.vertical {
                --_max-column-count-spread: var(--_max-column-count-portrait);
                --_max-width: var(--_max-block-size);
                --_max-height: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
                grid-template-columns:
                    minmax(var(--_half-gap), 1fr)
                    var(--_half-gap)
                    minmax(0, calc(var(--_max-width) - var(--_gap)))
                    var(--_half-gap)
                    minmax(var(--_half-gap), 1fr);
            }
            @container ${TWO_PAGE_LAYOUT_QUERY} {
                & {
                    --_max-column-count-spread: var(--_max-column-count);
                }
                &.vertical {
                    --_max-column-count-spread: var(--_max-column-count-portrait);
                }
            }
            @container ${VERTICAL_TWO_PAGE_LAYOUT_QUERY} {
                &.vertical {
                    --_max-column-count-spread: var(--_max-column-count);
                }
            }
        }
        #background {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
        }
        #container {
            grid-column: 2 / 5;
            grid-row: 2;
            position: relative;
            overflow: hidden;
            margin-inline: var(--_outside-overhang, 0px);
        }
        :host([flow="scrolled"]) #container {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
            overflow: auto;
            margin-inline: 0px;
            overscroll-behavior: contain;
        }
        #header {
            grid-column: 3 / 4;
            grid-row: 1;
        }
        #footer {
            grid-column: 3 / 4;
            grid-row: 3;
            align-self: end;
        }
        #header, #footer {
            display: grid;
            height: var(--_margin);
        }
        :is(#header, #footer) > * {
            display: flex;
            align-items: center;
            min-width: 0;
        }
        :is(#header, #footer) > * > * {
            width: 100%;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
            text-align: center;
            font-size: .75em;
            opacity: .6;
        }
        </style>
        <div id="top">
            <div id="background" part="filter"></div>
            <div id="header"></div>
            <div id="container"></div>
            <div id="footer"></div>
        </div>
        `

        this.#top = this.#root.getElementById('top')
        this.#background = this.#root.getElementById('background')
        this.#container = this.#root.getElementById('container')
        this.#header = this.#root.getElementById('header')
        this.#footer = this.#root.getElementById('footer')

        this.#observer.observe(this)
        this.#observer.observe(this.#container)
        this.#container.addEventListener('scroll', () => this.dispatchEvent(new Event('scroll')))
        this.#container.addEventListener('scroll', debounce(() => {
            if (this.scrolled) {
                if (this.#justAnchored) this.#justAnchored = false
                else {
                    this.cancelNavigation()
                    this.#afterScroll('scroll')
                }
            }
        }, 250))

        this.#bindTouchListeners(this)
        this.addEventListener('load', ({ detail: { doc } }) => {
            this.#bindTouchListeners(doc)
        })

        this.addEventListener('relocate', ({ detail }) => {
            if (detail.reason === 'selection') setSelectionTo(this.#anchor, 0)
            else if (detail.reason === 'navigation') {
                if (this.#anchor === 1) setSelectionTo(detail.range, 1)
                else if (typeof this.#anchor === 'number')
                    setSelectionTo(detail.range, -1)
                else setSelectionTo(this.#anchor, -1)
            }
        })
        const checkPointerSelection = debounce((range, sel) => {
            if (!sel.rangeCount) return
            const selRange = sel.getRangeAt(0)
            const backward = selectionIsBackward(sel)
            if (backward && selRange.compareBoundaryPoints(Range.START_TO_START, range) < 0)
                this.#turnPage(-1, undefined, 'selection-page')
            else if (!backward && selRange.compareBoundaryPoints(Range.END_TO_END, range) > 0)
                this.#turnPage(1, undefined, 'selection-page')
        }, 700)
        this.addEventListener('load', ({ detail: { doc } }) => {
            let isPointerSelecting = false
            doc.addEventListener('pointerdown', () => isPointerSelecting = true)
            doc.addEventListener('pointerup', () => isPointerSelecting = false)
            let isKeyboardSelecting = false
            doc.addEventListener('keydown', () => isKeyboardSelecting = true)
            doc.addEventListener('keyup', () => isKeyboardSelecting = false)
            doc.addEventListener('selectionchange', () => {
                if (this.scrolled) return
                const range = this.#lastVisibleRange
                if (!range) return
                const sel = doc.getSelection()
                if (!sel.rangeCount) return
                if (isPointerSelecting && sel.type === 'Range')
                    checkPointerSelection(range, sel)
                else if (isKeyboardSelecting) {
                    const selRange = sel.getRangeAt(0).cloneRange()
                    const backward = selectionIsBackward(sel)
                    if (!backward) selRange.collapse()
                    this.#scrollToAnchor(selRange, 'selection-anchor')
                }
            })
            doc.addEventListener('focusin', e => this.scrolled ? null :
                // NOTE: `requestAnimationFrame` is needed in WebKit
                requestAnimationFrame(() => this.#scrollToAnchor(e.target)))
        })

        this.#mediaQueryListener = () => {
            if (!this.#view) return
            this.#background.style.background = getBackground(this.#view.document)
        }
        this.#mediaQuery.addEventListener('change', this.#mediaQueryListener)
    }
    attributeChangedCallback(name, _, value) {
        switch (name) {
            case 'outside-margin':
                // Outside padding is independent of the center column gap.
                // Removing the attribute restores the gap-based default.
                this.render()
                break
            case 'flow':
                this.#bindTouchListeners(this)
                if (this.#view?.document) this.#bindTouchListeners(this.#view.document)
                this.render()
                break
            case 'gap':
            case 'margin':
            case 'max-block-size':
                this.#top.style.setProperty('--_' + name, value)
                break
            case 'max-column-count':
            case 'max-inline-size':
                // needs explicit `render()` as it doesn't necessarily resize
                this.#top.style.setProperty('--_' + name, value)
                this.render()
                break
        }
    }
    open(book) {
        this.bookDir = book.dir
        this.sections = book.sections
        book.transformTarget?.addEventListener('data', ({ detail }) => {
            if (detail.type === 'application/xhtml+xml' || detail.type === 'text/html') {
                detail.data = Promise.resolve(detail.data)
                    .then(data => normalizeSingleImageSVG(data, detail.type))
                return
            }
            if (detail.type !== 'text/css') return
            const w = innerWidth
            const h = innerHeight
            detail.data = Promise.resolve(detail.data).then(data => data
                // unprefix as most of the props are (only) supported unprefixed
                .replace(/(?<=[{\s;])-epub-/gi, '')
                // replace vw and vh as they cause problems with layout
                .replace(/(\d*\.?\d+)vw/gi, (_, d) => parseFloat(d) * w / 100 + 'px')
                .replace(/(\d*\.?\d+)vh/gi, (_, d) => parseFloat(d) * h / 100 + 'px')
                // `page-break-*` unsupported in columns; replace with `column-break-*`
                .replace(/page-break-(after|before|inside)\s*:/gi, (_, x) =>
                    `-webkit-column-break-${x}:`)
                .replace(/break-(after|before|inside)\s*:\s*(avoid-)?page/gi, (_, x, y) =>
                    `break-${x}: ${y ?? ''}column`))
        })
    }
    #createView(staging = false) {
        let view
        view = new View({
            container: this,
            onExpand: () => {
                if (this.#view === view && this.#sectionTransitionCount === 0) {
                    this.#scrollToAnchor(this.#anchor)
                }
            },
        })
        if (staging) Object.assign(view.element.style, {
            position: 'absolute',
            inset: '0',
            visibility: 'hidden',
            pointerEvents: 'none',
        })
        this.#container.append(view.element)
        return view
    }
    #showView(view) {
        if (this.#view && this.#view !== view) {
            this.#view.destroy()
            this.#view.element.remove()
        }
        Object.assign(view.element.style, {
            position: '',
            inset: '',
            visibility: '',
            pointerEvents: '',
        })
        this.#view = view
    }
    #beforeRender({ vertical, rtl, background }) {
        this.#vertical = vertical
        this.#rtl = rtl
        this.#top.classList.toggle('vertical', vertical)

        // set background to `doc` background
        // this is needed because the iframe does not fill the whole element
        this.#background.style.background = background

        const style = getComputedStyle(this.#top)
        const maxInlineSize = parseFloat(style.getPropertyValue('--_max-inline-size'))
        const maxColumnCount = parseInt(style.getPropertyValue('--_max-column-count-spread'))
        const margin = parseFloat(style.getPropertyValue('--_margin'))
        this.#margin = margin

        const g = parseFloat(style.getPropertyValue('--_gap')) / 100
        const flow = this.getAttribute('flow')
        const hostWidth = this.getBoundingClientRect().width
        // Preserve the old center gap: it was calculated from the container
        // before the outside margins were adapted, including the width cap.
        const oldWidth = Math.min(hostWidth * (1 - g), maxInlineSize * maxColumnCount)
        const horizontalGap = g / (1 - g) * oldWidth
        const outsideValue = parseFloat(this.getAttribute('outside-margin')) / 100
        const outsideRatio = Number.isFinite(outsideValue)
            ? Math.min(0.08, Math.max(0.02, outsideValue)) : g
        const outside = outsideRatio * (Math.min(hostWidth, 400)
            + Math.max(0, hostWidth - 400) * 0.7)
        const outsidePadding = vertical ? 0
            : flow === 'scrolled' ? outside : horizontalGap / 2
        // Publication padding contributes to the visible outside margin.
        // The flexible grid track also retains the existing width cap.
        const track = Math.max(0, outside - outsidePadding)
        if (!vertical) this.#top.style.setProperty('--_outside-track', `${track}px`)
        // CSS multicolumn stride equals one spread only when root padding is
        // half the column gap. Keep that invariant and expand the viewport
        // symmetrically when a user selects an outside margin below it.
        const overhang = vertical || flow === 'scrolled'
            ? 0 : Math.min(0, outside - outsidePadding)
        this.#top.style.setProperty('--_outside-overhang', `${overhang}px`)

        const { width, height } = this.#container.getBoundingClientRect()
        const size = vertical ? height : width
        const gap = vertical ? g / (1 - g) * size : horizontalGap
        if (flow === 'scrolled') {
            // FIXME: vertical-rl only, not -lr
            this.setAttribute('dir', vertical ? 'rtl' : 'ltr')
            this.#top.style.padding = '0'
            const columnWidth = maxInlineSize

            this.heads = null
            this.feet = null
            this.#header.replaceChildren()
            this.#footer.replaceChildren()

            return { flow, margin, gap, outsidePadding, columnWidth }
        }

        // The container ratio selects the spread. max-inline-size caps line
        // length; it must not prevent two pages on a smaller foldable display.
        const divisor = maxColumnCount
        const columnWidth = (size / divisor) - gap
        this.setAttribute('dir', rtl ? 'rtl' : 'ltr')

        const marginalDivisor = vertical
            ? Math.min(2, Math.ceil(width / maxInlineSize))
            : divisor
        const marginalStyle = {
            gridTemplateColumns: `repeat(${marginalDivisor}, 1fr)`,
            gap: `${gap}px`,
            direction: this.bookDir === 'rtl' ? 'rtl' : 'ltr',
        }
        Object.assign(this.#header.style, marginalStyle)
        Object.assign(this.#footer.style, marginalStyle)
        const heads = makeMarginals(marginalDivisor, 'head')
        const feet = makeMarginals(marginalDivisor, 'foot')
        this.heads = heads.map(el => el.children[0])
        this.feet = feet.map(el => el.children[0])
        this.#header.replaceChildren(...heads)
        this.#footer.replaceChildren(...feet)

        return { height, width, margin, gap, outsidePadding, columnWidth }
    }
    render() {
        if (!this.#view) return
        // The active scroll axis changes with the flow. Clear the old axis so
        // a paginated scrollLeft cannot push scrolled content off-screen (and
        // a scrolled scrollTop cannot do the same after returning to pages).
        const inactiveScrollProp = this.scrollProp === 'scrollTop'
            ? 'scrollLeft' : 'scrollTop'
        this.#container[inactiveScrollProp] = 0
        this.#view.render(this.#beforeRender({
            vertical: this.#vertical,
            rtl: this.#rtl,
        }))
        this.#scrollToAnchor(this.#anchor)
    }
    async #waitForUnlocked(timeoutMs = PROGRAMMATIC_NAVIGATION_READY_TIMEOUT_MS) {
        const deadline = Date.now() + Math.max(0, timeoutMs)
        while (this.#locked) {
            if (Date.now() >= deadline) return false
            await wait(16)
        }
        return true
    }
    async waitForNavigationReady(timeoutMs = PROGRAMMATIC_NAVIGATION_READY_TIMEOUT_MS) {
        const deadline = Date.now() + Math.max(0, timeoutMs)
        if (!await this.#waitForUnlocked(timeoutMs)) return false
        if (!this.#view) return false

        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()))
        try {
            // Foreground resume can deliver the remote-progress prompt before
            // ResizeObserver, fonts, and replaced elements have produced their
            // final page geometry. Stabilize the hidden modal-covered viewport
            // first so the accepted CFI is applied only once against final layout.
            await this.#view.waitForPagination(controller.signal)
            if (controller.signal.aborted || this.#locked || !this.#view) return false
            for (let i = 0; i < 2; i++) {
                this.render()
                await waitForFrame(window, controller.signal)
            }
            return !controller.signal.aborted && !this.#locked && Boolean(this.#view)
        } catch (error) {
            if (isAbortError(error)) return false
            throw error
        } finally {
            clearTimeout(timeout)
        }
    }
    async #waitForStablePagination(view, task, timeoutMs = PROGRAMMATIC_NAVIGATION_READY_TIMEOUT_MS) {
        const controller = new AbortController()
        const abort = () => controller.abort()
        task.signal.addEventListener('abort', abort, { once: true })
        const timeout = setTimeout(abort, Math.max(1, timeoutMs))
        try {
            await view.waitForPagination(controller.signal)
            if (controller.signal.aborted || !this.#navigation.isCurrent(task)) {
                throw createAbortError()
            }
        } finally {
            clearTimeout(timeout)
            task.signal.removeEventListener('abort', abort)
        }
    }
    get scrolled() {
        return this.getAttribute('flow') === 'scrolled'
    }
    get swipeNavigation() {
        return this.getAttribute('swipe-navigation') !== 'false'
    }
    get scrollProp() {
        const { scrolled } = this
        return this.#vertical ? (scrolled ? 'scrollLeft' : 'scrollTop')
            : scrolled ? 'scrollTop' : 'scrollLeft'
    }
    get sideProp() {
        const { scrolled } = this
        return this.#vertical ? (scrolled ? 'width' : 'height')
            : scrolled ? 'height' : 'width'
    }
    get size() {
        return this.#container.getBoundingClientRect()[this.sideProp]
    }
    get viewSize() {
        return this.#view?.element?.getBoundingClientRect?.()[this.sideProp] ?? 0
    }
    get start() {
        return Math.abs(this.#container[this.scrollProp])
    }
    get end() {
        return this.start + this.size
    }
    get page() {
        return Math.floor(((this.start + this.end) / 2) / this.size)
    }
    get pages() {
        return Math.round(this.viewSize / this.size)
    }
    scrollBy(dx, dy) {
        const delta = this.#vertical ? dy : dx
        const element = this.#container
        const { scrollProp } = this
        const [offset, a, b] = this.#scrollBounds
        const rtl = this.#rtl
        const min = rtl ? offset - b : offset - a
        const max = rtl ? offset + a : offset + b
        element[scrollProp] = Math.max(min, Math.min(max,
            element[scrollProp] + delta))
    }
    snap(vx, vy) {
        if (!this.#view || !this.#scrollBounds) return false
        this.cancelNavigation()
        const velocity = this.#vertical ? vy : vx
        const [offset, a, b] = this.#scrollBounds
        const { start, end, pages, size } = this
        const min = Math.abs(offset) - a
        const max = Math.abs(offset) + b
        const d = velocity * (this.#rtl ? -size : size)
        const page = Math.floor(
            Math.max(min, Math.min(max, (start + end) / 2
                + (isNaN(d) ? 0 : d))) / size)

        this.#scrollToPage(page, 'snap').then(() => {
            const dir = page <= 0 ? -1 : page >= pages - 1 ? 1 : null
            if (dir) return this.#navigateResolved({
                index: this.#adjacentIndex(dir),
                anchor: dir < 0 ? SECTION_END : () => 0,
            })
        })
    }
    #onTouchStart(e) {
        const touch = e.changedTouches[0]
        this.#touchState = {
            x: touch?.screenX, y: touch?.screenY,
            t: e.timeStamp,
            vx: 0, xy: 0,
        }
    }
    #bindTouchListeners(target) {
        target.removeEventListener('touchstart', this.#touchStartListener)
        target.removeEventListener('touchmove', this.#touchMoveListener)
        target.removeEventListener('touchend', this.#touchEndListener)
        target.addEventListener('touchstart', this.#touchStartListener, { passive: true })
        target.addEventListener('touchmove', this.#touchMoveListener, {
            passive: this.scrolled,
        })
        target.addEventListener('touchend', this.#touchEndListener, { passive: true })
    }
    #onTouchMove(e) {
        const state = this.#touchState
        if (!state) return
        if (hasActiveTextSelection(e)) {
            state.selecting = true
            return
        }
        if (state.pinched) return
        state.pinched = globalThis.visualViewport.scale > 1
        if (this.scrolled || state.pinched) return
        if (!this.swipeNavigation) return
        if (e.touches.length > 1) {
            if (this.#touchScrolled) e.preventDefault()
            return
        }
        e.preventDefault()
        const touch = e.changedTouches[0]
        const x = touch.screenX, y = touch.screenY
        const dx = state.x - x, dy = state.y - y
        const dt = e.timeStamp - state.t
        state.x = x
        state.y = y
        state.t = e.timeStamp
        state.vx = dx / dt
        state.vy = dy / dt
        this.#touchScrolled = true
        this.scrollBy(dx, dy)
    }
    #onTouchEnd(e) {
        this.#touchScrolled = false
        if (this.#touchState?.selecting || hasActiveTextSelection(e)) {
            this.#touchState = null
            return
        }
        if (this.scrolled) return
        if (!this.swipeNavigation) {
            this.#touchState = null
            return
        }

        // XXX: Firefox seems to report scale as 1... sometimes...?
        // at this point I'm basically throwing `requestAnimationFrame` at
        // anything that doesn't work
        requestAnimationFrame(() => {
            if (globalThis.visualViewport.scale === 1)
                this.snap(this.#touchState.vx, this.#touchState.vy)
        })
    }
    // allows one to process rects as if they were LTR and horizontal
    #getRectMapper() {
        if (this.scrolled) {
            const size = this.viewSize
            const margin = this.#margin
            return this.#vertical
                ? ({ left, right }) =>
                    ({ left: size - right - margin, right: size - left - margin })
                : ({ top, bottom }) => ({ left: top + margin, right: bottom + margin })
        }
        const pxSize = this.pages * this.size
        return this.#rtl
            ? ({ left, right }) =>
                ({ left: pxSize - right, right: pxSize - left })
            : this.#vertical
                ? ({ top, bottom }) => ({ left: top, right: bottom })
                : f => f
    }
    async #scrollToRect(rect, reason) {
        if (this.scrolled) {
            const offset = this.#getRectMapper()(rect).left - this.#margin
            return this.#scrollTo(offset, reason)
        }
        const offset = this.#getRectMapper()(rect).left
        return this.#scrollToPage(Math.floor(offset / this.size) + (this.#rtl ? -1 : 1), reason)
    }
    async #scrollTo(offset, reason, smooth) {
        const element = this.#container
        const { scrollProp, size } = this
        if (element[scrollProp] === offset) {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
            return
        }
        // FIXME: vertical-rl only, not -lr
        if (this.scrolled && this.#vertical) offset = -offset
        if ((reason === 'snap' || smooth) && this.hasAttribute('animated')) return animate(
            element[scrollProp], offset, 300, easeOutQuad,
            x => element[scrollProp] = x,
        ).then(() => {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
        })
        else {
            element[scrollProp] = offset
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
        }
    }
    async #scrollToPage(page, reason, smooth) {
        const offset = this.size * (this.#rtl ? -page : page)
        return this.#scrollTo(offset, reason, smooth)
    }
    async scrollToAnchor(anchor, select, reason) {
        return this.#scrollToAnchor(anchor, reason ?? (select ? 'selection' : 'navigation'))
    }
    async #scrollToAnchor(anchor, reason = 'anchor') {
        this.#anchor = anchor
        if (!(this.size > 0) || !Number.isFinite(this.size)) return false
        const rects = uncollapse(anchor)?.getClientRects?.()
        // if anchor is an element or a range
        if (rects) {
            // when the start of the range is immediately after a hyphen in the
            // previous column, there is an extra zero width rect in that column
            const rect = Array.from(rects)
                .find(r => r.width > 0 && r.height > 0) || rects[0]
            // A detached/hidden range cannot establish a page position. Do not
            // report navigation as successful: callers can retry an anchor CFI
            // or preserve the current page instead of silently showing page 1.
            if (!rect) return false
            await this.#scrollToRect(rect, reason)
            const offset = this.#getRectMapper()(rect).left
            if (!Number.isFinite(offset)) return false
            if (this.scrolled) {
                const expected = Math.min(Math.max(0, offset - this.#margin),
                    Math.max(0, this.viewSize - this.size))
                return Math.abs(this.start - expected) <= 2
            }
            const expectedPage = Math.floor(offset / this.size) + (this.#rtl ? -1 : 1)
            return this.page === Math.abs(expectedPage)
        }
        // if anchor is a fraction
        if (this.scrolled) {
            await this.#scrollTo(anchor * this.viewSize, reason)
            return true
        }
        const { pages } = this
        if (!pages) return false
        const textPages = pages - 2
        const newPage = Math.round(anchor * (textPages - 1))
        await this.#scrollToPage(newPage + 1, reason)
        return true
    }
    #getVisibleRange() {
        if (this.scrolled) return getVisibleRange(this.#view.document,
            this.start + this.#margin, this.end - this.#margin, this.#getRectMapper())
        const size = this.#rtl ? -this.size : this.size
        return getVisibleRange(this.#view.document,
            this.start - size, this.end - size, this.#getRectMapper())
    }
    #afterScroll(reason) {
        const range = this.#getVisibleRange()
        this.#lastVisibleRange = range
        // don't set new anchor if relocation was to scroll to anchor
        if (this.#navigationContext) {
            this.#anchor = range
            this.#justAnchored = true
        }
        else if (reason !== 'selection'
            && reason !== 'selection-page'
            && reason !== 'selection-anchor'
            && reason !== 'navigation'
            && reason !== 'anchor')
            this.#anchor = range
        else this.#justAnchored = true

        const index = this.#index
        const detail = { reason, range, index, ...this.#navigationContext }
        if (this.scrolled) detail.fraction = this.start / this.viewSize
        else if (this.pages > 0) {
            const { page, pages } = this
            this.#header.style.visibility = page > 1 ? 'visible' : 'hidden'
            detail.fraction = (page - 1) / (pages - 2)
            detail.size = 1 / (pages - 2)
        }
        this.dispatchEvent(new CustomEvent('relocate', { detail }))
    }
    async #display({
        index, src, anchor, select, reason, navigationSource, navigationId, stable,
    }, task) {
        if (!this.#navigation.isCurrent(task)) throw createAbortError()
        const navigationContext = navigationSource
            ? { navigationSource, navigationId }
            : null
        const collectTiming = isReaderOpenTimingActive()
        const hasFocus = this.#view?.document?.hasFocus()
        const atSectionEnd = anchor === SECTION_END
        if (src) {
            const oldIndex = this.#index
            const view = this.#createView(true)
            this.#sectionTransitionCount += 1
            const afterLoad = doc => {
                if (doc.head) {
                    const $styleBefore = doc.createElement('style')
                    doc.head.prepend($styleBefore)
                    const $style = doc.createElement('style')
                    doc.head.append($style)
                    this.#styleMap.set(doc, [$styleBefore, $style])
                    // The staging document must use the real reader CSS before
                    // its first column calculation. Applying it only after the
                    // view is shown causes a second user-visible pagination.
                    this.#writeStyles(doc, this.#styles)
                }
            }
            const beforeRender = this.#beforeRender.bind(this)
            try {
                try {
                    const sectionLoadStartedAt = collectTiming ? timingNow() : 0
                    await view.load(src, afterLoad, beforeRender, task.signal)
                    if (collectTiming) emitReaderOpenTiming({
                        phase: 'foliate-section-load',
                        durationMs: timingNow() - sectionLoadStartedAt,
                        sectionIndex: index,
                        sectionSize: this.sections[index]?.size,
                    })
                } catch (error) {
                    view.destroy()
                    view.element.remove()
                    throw error
                }
                if (!this.#navigation.isCurrent(task)) {
                    view.destroy()
                    view.element.remove()
                    throw createAbortError()
                }
                try {
                    const stabilizationStartedAt = collectTiming ? timingNow() : 0
                    let stabilization = 'none'
                    let readerFontTiming
                    if (stable) {
                        stabilization = 'stable'
                        await this.#waitForStablePagination(view, task)
                    } else if (atSectionEnd) {
                        stabilization = 'section-end'
                        await view.waitForPagination(task.signal)
                    } else if (usesRidiReaderFont(this.#styles)) {
                        // RIDIBatang is embedded by the app before init. Keep the
                        // staging view hidden until that selected reader font has
                        // produced its final column metrics.
                        stabilization = 'ridi-font'
                        readerFontTiming = await view.waitForReaderFont('RIDIBatang', task.signal)
                    }
                    const stabilizationDurationMs = collectTiming
                        ? timingNow() - stabilizationStartedAt
                        : undefined
                    const sectionTiming = {
                        sectionIndex: index,
                        sectionSize: this.sections[index]?.size,
                    }
                    if (collectTiming) emitReaderOpenTiming({
                        phase: 'foliate-section-stabilize',
                        durationMs: stabilizationDurationMs,
                        ...sectionTiming,
                        status: stabilization,
                    })
                    if (collectTiming && readerFontTiming) {
                        emitReaderOpenTiming({
                            phase: 'foliate-reader-font-load',
                            durationMs: readerFontTiming.fontLoadMs,
                            ...sectionTiming,
                            status: 'RIDIBatang',
                        })
                        emitReaderOpenTiming({
                            phase: 'foliate-reader-font-frame',
                            durationMs: readerFontTiming.frameWaitMs,
                            ...sectionTiming,
                        })
                        emitReaderOpenTiming({
                            phase: 'foliate-reader-font-expand',
                            durationMs: readerFontTiming.expandMs,
                            ...sectionTiming,
                        })
                        emitReaderOpenTiming({
                            phase: 'foliate-content-range-rect',
                            durationMs: readerFontTiming.contentRangeRectMs,
                            ...sectionTiming,
                        })
                        emitReaderOpenTiming({
                            phase: 'foliate-root-rect',
                            durationMs: readerFontTiming.rootRectMs,
                            ...sectionTiming,
                        })
                    }
                } catch (error) {
                    view.destroy()
                    view.element.remove()
                    throw error
                }
                if (!this.#navigation.isCurrent(task)) {
                    view.destroy()
                    view.element.remove()
                    throw createAbortError()
                }
                this.#index = index
                this.#navigationContext = navigationContext
                this.#showView(view)
            } finally {
                this.#sectionTransitionCount -= 1
            }
            this.sections[oldIndex]?.unload?.()
            this.setStyles(this.#styles)
            this.dispatchEvent(new CustomEvent('load', { detail: {
                doc: view.document, index,
            } }))
            this.dispatchEvent(new CustomEvent('create-overlayer', {
                detail: {
                    doc: view.document, index,
                    attach: overlayer => view.overlayer = overlayer,
                },
            }))
        } else {
            this.#index = index
            this.#navigationContext = navigationContext
            if (stable) await this.#waitForStablePagination(this.#view, task)
        }
        if (!this.#navigation.isCurrent(task)) throw createAbortError()
        const anchorStartedAt = collectTiming ? timingNow() : 0
        const resolveAnchor = () => (typeof anchor === 'function'
            ? anchor(this.#view.document) : atSectionEnd ? 1 : anchor)
        const anchorFailure = target => {
            emitReaderOpenTiming({
                phase: 'foliate-section-anchor', status: 'anchor-rejected',
                sectionIndex: index, actualPage: this.page, actualPages: this.pages,
                targetRectCount: uncollapse(target)?.getClientRects?.().length ?? 0,
            })
            return false
        }
        if (atSectionEnd && !this.scrolled) {
            await this.#scrollToPage(Math.max(1, this.pages - 2), reason)
            // Keep subsequent font/resize expansion pinned to the calculated
            // end instead of replacing it with a pre-layout visible Range.
            this.#anchor = 1
            this.#justAnchored = true
        } else {
            const target = resolveAnchor()
            // A missing CFI range is not permission to fall back to fraction 0.
            if (typeof anchor === 'function' && target == null) return anchorFailure(target)
            const anchored = await this.scrollToAnchor(target ?? 0, select, reason)
            if (anchored === false) return anchorFailure(target)
        }
        if (collectTiming) emitReaderOpenTiming({
            phase: 'foliate-section-anchor',
            durationMs: timingNow() - anchorStartedAt,
            sectionIndex: index,
            sectionSize: this.sections[index]?.size,
            status: atSectionEnd
                ? 'end'
                : typeof anchor === 'function'
                  ? 'range'
                  : 'fraction',
        })
        if (!this.#navigation.isCurrent(task)) throw createAbortError()
        if (stable) {
            const win = this.#view?.document?.defaultView ?? window
            for (let i = 0; i < 2; i++) {
                await waitForFrame(win, task.signal)
                if (!this.#navigation.isCurrent(task)) throw createAbortError()
                this.render()
            }
            // Recheck the requested anchor after expansion instead of accepting
            // a successful call whose final viewport stayed at the beginning.
            if (!atSectionEnd) {
                const target = resolveAnchor()
                if (typeof anchor === 'function' && target == null) return anchorFailure(target)
                if (!await this.scrollToAnchor(target ?? 0, select, reason)) return anchorFailure(target)
            }
        }
        if (hasFocus) this.focusView()
    }
    #canGoToIndex(index) {
        return index >= 0 && index <= this.sections.length - 1
    }
    async #goTo({ index, anchor, select, reason, navigationSource, navigationId, stable }, task) {
        if (index === this.#index && this.#view) return this.#display({
            index, anchor, select, reason, navigationSource, navigationId, stable,
        }, task)
        const src = await this.sections[index].load(task.signal)
        if (!this.#navigation.isCurrent(task)) throw createAbortError()
        return this.#display({
            index, src, anchor, select, reason, navigationSource, navigationId, stable,
        }, task)
    }
    async #navigateResolved(resolved) {
        const task = this.#navigation.begin()
        this.#pendingNavigationSource = resolved?.navigationSource ?? null
        if (!resolved?.navigationSource) this.#navigationContext = null
        try {
            const displayed = await this.#goTo(resolved, task)
            if (displayed === false) {
                this.#navigation.finish(task)
                if (this.#navigation.isCurrent(task)) this.#pendingNavigationSource = null
                return false
            }
            this.#navigation.finish(task)
            if (this.#navigation.isCurrent(task)) this.#pendingNavigationSource = null
            return resolved
        } catch (error) {
            if (this.#navigation.isCurrent(task)) {
                this.#navigation.finish(task)
                this.#pendingNavigationSource = null
            }
            if (!isAbortError(error)) {
                console.warn(error)
                console.warn(new Error(`Failed to load section ${resolved?.index}`))
                throw error
            }
            return false
        }
    }
    async goTo(target) {
        const resolved = await target
        if (resolved?.stable) {
            // A user page turn can start after the app's pre-adoption readiness
            // check but before the remote canonical commit reaches this call.
            // Stable remote navigation owns that post-commit window and waits
            // for the bounded page-turn lock instead of reporting a false failure.
            if (!await this.#waitForUnlocked()) return false
        } else if (this.#locked) return false
        if (this.#canGoToIndex(resolved?.index)) return this.#navigateResolved(resolved)
        return false
    }
    cancelNavigation(source) {
        if (source
            && this.#pendingNavigationSource !== source
            && this.#navigationContext?.navigationSource !== source) return false
        this.#navigation.cancel()
        this.#navigationContext = null
        this.#pendingNavigationSource = null
        return true
    }
    #scrollPrev(distance, reason = 'page') {
        if (!this.#view) return true
        if (this.scrolled) {
            if (this.start > 0) return this.#scrollTo(
                Math.max(0, this.start - (distance ?? this.size)), null, true)
            return true
        }
        if (this.atStart) return
        const page = this.page - 1
        return this.#scrollToPage(page, reason, true).then(() => page <= 0)
    }
    #scrollNext(distance, reason = 'page') {
        if (!this.#view) return true
        if (this.scrolled) {
            if (this.viewSize - this.end > 2) return this.#scrollTo(
                Math.min(this.viewSize, distance ? this.start + distance : this.end), null, true)
            return true
        }
        if (this.atEnd) return
        const page = this.page + 1
        const pages = this.pages
        return this.#scrollToPage(page, reason, true).then(() => page >= pages - 1)
    }
    get atStart() {
        return this.#adjacentIndex(-1) == null && this.page <= 1
    }
    get atEnd() {
        return this.#adjacentIndex(1) == null && this.page >= this.pages - 2
    }
    #adjacentIndex(dir) {
        for (let index = this.#index + dir; this.#canGoToIndex(index); index += dir)
            if (this.sections[index]?.linear !== 'no') return index
    }
    async #turnPage(dir, distance, reason = 'page') {
        if (this.#locked) return false
        this.cancelNavigation()
        this.#locked = true
        try {
            const prev = dir === -1
            const isSelectionPage = reason === 'selection-page'
            if (isSelectionPage && (prev ? this.page <= 1 : this.page >= this.pages - 2)) {
                return false
            }
            const adjacentIndex = this.#adjacentIndex(dir)
            const atSectionBoundary = !this.scrolled
                && adjacentIndex != null
                && (prev ? this.page <= 1 : this.page >= this.pages - 2)
            // The outer pages are blank sentinels used by swipe/snap gestures.
            // A discrete page-turn tap does not need to visit that sentinel
            // before loading the adjacent spine section. Skipping it also avoids
            // an expensive visible-range/CFI scan over the outgoing section,
            // which is particularly costly for large TXT-generated chapters on
            // iPad WebKit.
            const shouldGo = atSectionBoundary || await (prev
                ? this.#scrollPrev(distance, reason)
                : this.#scrollNext(distance, reason))
            if (shouldGo) await this.#navigateResolved({
                index: adjacentIndex,
                anchor: prev ? SECTION_END : () => 0,
                reason,
            })
            if (shouldGo || !this.hasAttribute('animated')) await wait(100)
            return true
        } finally {
            this.#locked = false
        }
    }
    prev(distance) {
        return this.#turnPage(-1, distance)
    }
    next(distance) {
        return this.#turnPage(1, distance)
    }
    prevSection() {
        return this.goTo({ index: this.#adjacentIndex(-1) })
    }
    nextSection() {
        return this.goTo({ index: this.#adjacentIndex(1) })
    }
    firstSection() {
        const index = this.sections.findIndex(section => section.linear !== 'no')
        return this.goTo({ index })
    }
    lastSection() {
        const index = this.sections.findLastIndex(section => section.linear !== 'no')
        return this.goTo({ index })
    }
    getContents() {
        if (this.#view) return [{
            index: this.#index,
            overlayer: this.#view.overlayer,
            doc: this.#view.document,
        }]
        return []
    }
    #applyReaderBackground(doc) {
        if (!doc?.body || !this.#readerBackground) return
        const { color, image = 'none', size = 'auto' } = this.#readerBackground
        // Paint the page and column gaps on one canvas. Inline priority keeps
        // publication :root / body rules from painting a second background.
        doc.documentElement.style.setProperty('background', color, 'important')
        doc.documentElement.style.setProperty('background-image', image, 'important')
        doc.documentElement.style.setProperty('background-size', size, 'important')
        doc.body.style.setProperty('background', 'transparent', 'important')
    }
    setBackground(background) {
        this.#readerBackground = { ...background }
        const doc = this.#view?.document
        this.#applyReaderBackground(doc)
        if (doc) this.#background.style.background = getBackground(doc)
    }
    #writeStyles(doc, styles) {
        if (!doc || styles == null) return false
        const $$styles = this.#styleMap.get(doc)
        if (!$$styles) return false
        const [$beforeStyle, $style] = $$styles
        let changed = false
        if (Array.isArray(styles)) {
            const [beforeStyle, style] = styles
            if ($beforeStyle.textContent !== beforeStyle) {
                $beforeStyle.textContent = beforeStyle
                changed = true
            }
            if ($style.textContent !== style) {
                $style.textContent = style
                changed = true
            }
        } else if ($style.textContent !== styles) {
            $style.textContent = styles
            changed = true
        }
        this.#applyReaderBackground(doc)
        return changed
    }
    setStyles(styles) {
        this.#styles = styles
        const doc = this.#view?.document
        const changed = this.#writeStyles(doc, styles)
        if (!doc || !changed) return

        // NOTE: needs `requestAnimationFrame` in Chromium
        requestAnimationFrame(() =>
            this.#background.style.background = getBackground(doc))

        // needed because the resize observer doesn't work in Firefox
        doc.fonts?.ready?.then(() => this.#view?.expand())
    }
    focusView() {
        this.#view.document.defaultView.focus()
    }
    destroy() {
        this.cancelNavigation()
        this.#observer.unobserve(this)
        this.#view?.destroy()
        this.#view = null
        this.sections[this.#index]?.unload?.()
        this.#mediaQuery.removeEventListener('change', this.#mediaQueryListener)
    }
}

if (!customElements.get('foliate-paginator')) {
    customElements.define('foliate-paginator', Paginator)
}

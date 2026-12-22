import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { z } from 'zod'
import { drawings } from '../../db/schema'
import { getBoard } from '../drawings/access'
import { visibleScene, type SceneElement } from '../drawings/scene'
import { createBoard, deleteBoard, listBoards, loadContent, replaceContent, setPublic } from '../drawings/store'
import { generatePng } from '../export/png'

type Env = {
  DB: D1Database
  STORAGE: R2Bucket
  BROWSER: Fetcher
}

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] }
}

function error(message: string) {
  return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true }
}

export function createMcpServer() {
  return new McpServer(
    { name: 'boards', title: 'Boards', version: '1.0.0' },
    {
      instructions:
        "Create and edit the user's Excalidraw boards. Call read_guide before drawing for the first time: it has the sizing rules that stop text from being cut off. Use create_diagram for a new board, and get_drawing then update_drawing to change one. Give the user the editUrl. Boards are private; make one public only when the user asks for a public link.",
    },
  )
}

/**
 * Register all FlareDraw tools on the MCP server.
 * Each tool handler receives userId and env for scoped operations.
 */
export function registerResources(server: McpServer) {
  server.resource(
    'element-guide',
    'excalidraw://guide/elements',
    {
      description: 'IMPORTANT: Read this guide before creating any diagrams. Contains element sizing rules, font metrics, color palettes, layout patterns, and gotchas for generating well-formed Excalidraw elements.',
      mimeType: 'text/markdown',
    },
    async () => ({
      contents: [
        {
          uri: 'excalidraw://guide/elements',
          mimeType: 'text/markdown',
          text: ELEMENT_GUIDE,
        },
      ],
    }),
  )
}

const ELEMENT_GUIDE = `# Excalidraw Element Guide

Read this before creating diagrams. Following these rules prevents text clipping, overlapping elements, and broken arrows.

## Text Sizing (CRITICAL)

Text width and height must be calculated from the content. Excalidraw does NOT auto-size elements in raw JSON.

**Width formula**: \`width = longestLineCharCount × fontSize × 0.6 + 20\`
**Height formula**: \`height = lineCount × fontSize × 1.35 + 10\`

| fontSize | Approx char width | Line height |
|----------|------------------|-------------|
| 14 | 8.4px | 19px |
| 16 | 9.6px | 22px |
| 20 | 12px | 27px |
| 24 | 14.4px | 32px |
| 28 | 16.8px | 38px |
| 36 | 21.6px | 49px |

**Example**: Text "Hello World" at fontSize 20:
- Chars: 11, width = 11 × 20 × 0.6 + 20 = 152px
- Lines: 1, height = 1 × 20 × 1.35 + 10 = 37px

**Multi-line**: For "Line One\\nLine Two" at fontSize 16:
- Longest line: 8 chars, width = 8 × 16 × 0.6 + 20 = 97px
- Lines: 2, height = 2 × 16 × 1.35 + 10 = 53px

## Container Sizing

Containers (rectangles, ellipses) holding text need padding beyond the text bounds.

**Container width** = text width + 60px (30px padding each side)
**Container height** = text height + 40px (20px padding top/bottom)

For a label "Database" at fontSize 20:
- Text: 8 chars × 20 × 0.6 + 20 = 116px wide, 37px tall
- Container: 176px wide × 77px tall (minimum)
- Round up to nice numbers: 180 × 80

**Minimum container sizes**: 120×60px for labels, 200×80px for descriptions.

## Font Families

| ID | Name | Style | Use for |
|----|------|-------|---------|
| 1 | Virgil | Handwriting | Legacy — use 5 instead |
| 2 | Helvetica | Sans-serif | Professional/formal diagrams |
| 3 | Cascadia | Monospace | Code, technical labels |
| 5 | Excalifont | Handwriting | **Default** — casual diagrams |

**Always use fontFamily: 5** unless specifically asked for a professional style (use 2) or code (use 3).

## Color Palettes

### Semantic (recommended)
| Purpose | Background | Stroke |
|---------|-----------|--------|
| Information/Input | #a5d8ff | #1971c2 |
| Success/Database | #b2f2bb | #2f9e44 |
| Warning/Decision | #ffec99 | #f08c00 |
| Error/Danger | #ffc9c9 | #e03131 |
| External/Storage | #d0bfff | #9c36b5 |
| Neutral | #e9ecef | #868e96 |

### Component-based
| Component | Background | Stroke |
|-----------|-----------|--------|
| Frontend | #dae8fc | #6c8ebf |
| Backend/API | #e1d5e7 | #9673a6 |
| Database | #d5e8d4 | #82b366 |
| Storage | #fff2cc | #d6b656 |
| AI/ML | #f8cecc | #b85450 |
| Cache/Queue | #ffe6cc | #d79b00 |

## Layout Rules

- **Grid spacing**: Use multiples of 50px for element positions
- **Gap between elements**: 50-80px minimum (never less than 30px)
- **Direction**: Left-to-right for processes, top-to-bottom for hierarchies
- **Cognitive limit**: Maximum 9 major elements per diagram (7±2 rule)
- **Title**: Place at top, fontSize 28-36, centered above the diagram

### Standard vertical flow positions
Row 1: y=100, Row 2: y=250, Row 3: y=400, Row 4: y=550

## Arrows

- \`points\` are RELATIVE offsets from the arrow's x,y position, not absolute coordinates
- For horizontal arrow 200px long: \`points: [[0, 0], [200, 0]]\`
- For vertical arrow 150px down: \`points: [[0, 0], [0, 150]]\`
- \`endArrowhead: "arrow"\` for directional, \`null\` for association lines
- Solid stroke = primary flow, dashed = response/optional

### Arrow width/height
Set width and height to match the bounding box of the points array:
- Horizontal arrow 200px: \`width: 200, height: 0\`
- Diagonal arrow: \`width: deltaX, height: deltaY\`

## Gotchas (AVOID THESE)

1. **NEVER use diamond shapes** — arrow bindings break in raw JSON. Use styled rectangles for decisions.
2. **Text x is LEFT EDGE** not center. To center text at cx: \`x = cx - textWidth / 2\`
3. **Always set fillStyle: "solid"** for colored backgrounds. Default "hachure" looks messy with colors.
4. **Use roundness: { type: 3 }** for rounded rectangles (much cleaner than sharp corners).
5. **roughness: 1** for hand-drawn feel (default), **roughness: 0** for clean/professional.
6. **strokeWidth: 2** is the standard. Use 1 for subtle lines, 3-4 for emphasis.

## Minimal Element Template

\`\`\`json
{
  "type": "rectangle",
  "id": "unique-id",
  "x": 100, "y": 100,
  "width": 200, "height": 80,
  "backgroundColor": "#a5d8ff",
  "fillStyle": "solid",
  "strokeColor": "#1971c2",
  "strokeWidth": 2,
  "roundness": { "type": 3 }
}
\`\`\`

Text element:
\`\`\`json
{
  "type": "text",
  "id": "unique-text-id",
  "x": 120, "y": 120,
  "width": 160, "height": 27,
  "text": "My Label",
  "fontSize": 20,
  "fontFamily": 5,
  "textAlign": "center"
}
\`\`\`

## Diagram Patterns

### Architecture Diagram
- Top row: clients/frontends (blue)
- Middle row: services/APIs (purple)
- Bottom row: data stores (green)
- Arrows flow top-to-bottom

### Sequence Diagram
- Participant boxes across the top
- Vertical dashed lifelines
- Horizontal arrows between lifelines (alternating direction)
- Step labels above arrows

### Flowchart
- Start/end: rounded rectangles (green/red)
- Process: rectangles (blue)
- Decision: rectangles with orange/yellow (NOT diamonds)
- Vertical flow with arrows
`

export type McpContext = {
  userId: string
  env: Env
  origin: string
}

/** The context belongs to one request, so tools can never run as the user of a parallel request. */
export function registerTools(server: McpServer, ctx: McpContext) {
  const d1 = ctx.env.DB
  const notFound = () => error('Drawing not found, or you do not have the access this needs')
  const editUrl = (id: string) => `${ctx.origin}/draw/${id}`
  const publicLinks = (shareId: string) => ({
    shareId,
    shareUrl: `${ctx.origin}/s/${shareId}`,
    pngUrl: `${ctx.origin}/api/shares/${shareId}/png`,
  })

  // ─── read_guide ───
  server.tool(
    'read_guide',
    'IMPORTANT: Read this guide before creating any diagrams. Returns element sizing rules, font metrics, color palettes, layout patterns, and gotchas for generating well-formed Excalidraw elements.',
    {},
    { readOnlyHint: true },
    async () => ({
      content: [{ type: 'text' as const, text: ELEMENT_GUIDE }],
    }),
  )

  // ─── list_drawings ───
  server.tool(
    'list_drawings',
    'List the drawings the user owns, and the ones teammates shared with them',
    {
      limit: z.number().optional().describe('Max drawings to return (default 50)'),
    },
    { readOnlyHint: true },
    async ({ limit }) => text({ drawings: await listBoards(d1, ctx.userId, limit || 50) }),
  )

  // ─── get_drawing ───
  server.tool(
    'get_drawing',
    'Get the elements of a drawing (Excalidraw JSON) by ID. Image files are left out.',
    {
      drawingId: z.string().describe('Drawing ID'),
    },
    { readOnlyHint: true },
    async ({ drawingId }) => {
      const found = await getBoard(d1, drawingId, ctx.userId)
      const content = found && (await loadContent(d1, drawingId))
      if (!content) return notFound()
      const { id, title, elementCount, lastModified, createdAt } = found.drawing
      const { elements, appState } = visibleScene(JSON.parse(content.json))
      return text({ drawing: { id, title, elementCount, lastModified, createdAt, role: found.role, editUrl: editUrl(id), content: { elements, appState } } })
    },
  )

  // ─── create_drawing ───
  server.tool(
    'create_drawing',
    'Create a new Excalidraw drawing. It is private to the user until they share it.',
    {
      title: z.string().optional().describe('Drawing title (default: "Untitled")'),
      elements: z.array(z.record(z.unknown())).optional().describe('Excalidraw elements array'),
      appState: z.record(z.unknown()).optional().describe('Excalidraw appState (viewBackgroundColor, etc.)'),
    },
    { readOnlyHint: false, destructiveHint: false },
    async (input) => {
      const { id, title } = await createBoard(d1, ctx.userId, input)
      return text({ drawingId: id, title, editUrl: editUrl(id) })
    },
  )

  // ─── update_drawing ───
  server.tool(
    'update_drawing',
    "Update a drawing's content and/or title. The previous content stays in the drawing's version history.",
    {
      drawingId: z.string().describe('Drawing ID to update'),
      title: z.string().optional().describe('New title'),
      elements: z.array(z.record(z.unknown())).optional().describe('New Excalidraw elements array (replaces all elements)'),
      appState: z.record(z.unknown()).optional().describe('New appState'),
    },
    { readOnlyHint: false, destructiveHint: true },
    async ({ drawingId, title, elements, appState }) => {
      const found = await getBoard(d1, drawingId, ctx.userId, 'editor')
      if (!found) return notFound()

      if (elements !== undefined || appState !== undefined) {
        const saved = await replaceContent(d1, drawingId, ctx.userId, (current) => ({
          ...current,
          elements: elements ? elements.map((el) => ({ ...el, id: (el.id as string) || crypto.randomUUID() }) as SceneElement) : current.elements,
          appState: { ...current.appState, ...appState },
        }))
        if (!saved) return error('The drawing is being edited right now. Try again.')
      }
      if (title !== undefined) {
        await drizzle(d1).update(drawings).set({ title: title.trim() || 'Untitled' }).where(eq(drawings.id, drawingId))
      }
      return text({ updated: true, drawingId, editUrl: editUrl(drawingId) })
    },
  )

  // ─── delete_drawing ───
  server.tool(
    'delete_drawing',
    'Delete a drawing permanently, with its version history and comments (owner only)',
    {
      drawingId: z.string().describe('Drawing ID to delete'),
    },
    { readOnlyHint: false, destructiveHint: true },
    async ({ drawingId }) => {
      const found = await getBoard(d1, drawingId, ctx.userId, 'owner')
      if (!found) return notFound()
      await deleteBoard(d1, found.drawing)
      return text({ deleted: true, drawingId })
    },
  )

  // ─── share_drawing ───
  server.tool(
    'share_drawing',
    'Make a drawing PUBLIC: anyone with the link can view it without an account. Only call this when the user asks for a public link. Owner only.',
    {
      drawingId: z.string().describe('Drawing ID to share'),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async ({ drawingId }) => {
      const found = await getBoard(d1, drawingId, ctx.userId, 'owner')
      if (!found) return notFound()
      return text(publicLinks((await setPublic(d1, found.drawing, true))!))
    },
  )

  // ─── create_diagram ───
  server.tool(
    'create_diagram',
    'Create a drawing in one step. It is private unless public is true, which also returns a public share URL.',
    {
      title: z.string().optional().describe('Diagram title'),
      elements: z.array(z.record(z.unknown())).optional().describe('Excalidraw elements array'),
      appState: z.record(z.unknown()).optional().describe('Excalidraw appState'),
      public: z.boolean().optional().describe('Let anyone with the link view it without an account (default false). Only set this when the user asks for it.'),
      generatePng: z.boolean().optional().describe('Generate PNG via Browser Rendering (needs public, slower, default false)'),
    },
    { readOnlyHint: false, destructiveHint: false },
    async ({ public: isPublic, generatePng: shouldGeneratePng, ...input }) => {
      const { id, title } = await createBoard(d1, ctx.userId, input)
      const result = { drawingId: id, title, editUrl: editUrl(id), public: !!isPublic }
      if (!isPublic) return text(result)

      const found = await getBoard(d1, id, ctx.userId, 'owner')
      const links = publicLinks((await setPublic(d1, found!.drawing, true))!)
      if (shouldGeneratePng) {
        try {
          const png = await generatePng(ctx.env.BROWSER, links.shareUrl)
          await ctx.env.STORAGE.put(`shares/${links.shareId}.png`, png, { httpMetadata: { contentType: 'image/png' } })
        } catch (err) {
          console.error(JSON.stringify({ event: 'mcp_png_error', shareId: links.shareId, error: String(err) }))
          // Non-fatal — diagram was still created
        }
      }
      return text({ ...result, ...links })
    },
  )
}

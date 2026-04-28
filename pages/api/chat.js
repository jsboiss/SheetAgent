import Anthropic from '@anthropic-ai/sdk';

const model = 'claude-haiku-4-5';
const maxTokens = 1024;

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) {
    return [];
  }

  return messages
    .filter((x) => x && ['user', 'assistant'].includes(x.role) && typeof x.content === 'string')
    .map((x) => ({
      role: x.role,
      content: x.content,
    }));
}

function normalizeSheetData(sheetData) {
  if (!Array.isArray(sheetData)) {
    return [];
  }

  return sheetData
    .filter((x) => Array.isArray(x))
    .map((x) => x.map((y) => (y === null || y === undefined ? '' : String(y))));
}

function getColumnLetter(index) {
  let columnIndex = index + 1;
  let letters = '';

  while (columnIndex > 0) {
    const remainder = (columnIndex - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    columnIndex = Math.floor((columnIndex - 1) / 26);
  }

  return letters;
}

function buildCoordinateGrid(rows) {
  const width = rows.reduce((x, y) => Math.max(x, y.length), 0);
  const headers = rows[0] || [];
  const columns = Array.from({ length: width }).map((_, x) => ({
    letter: getColumnLetter(x),
    index: x,
    header: headers[x] || '',
  }));
  const gridRows = rows.map((x, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const cells = {};

    columns.forEach((y) => {
      const value = x[y.index] || '';
      cells[y.letter] = {
        a1: `${y.letter}${rowNumber}`,
        value,
      };
    });

    return {
      rowNumber,
      label: x[0] || '',
      cells,
    };
  });

  return {
    range: 'A1:Z500',
    columns,
    rows: gridRows,
  };
}

function buildSystemPrompt({ sheetData, sheetId, sheetTitle }) {
  const title = sheetTitle || 'Untitled spreadsheet';
  const id = sheetId || 'Unknown sheet ID';
  const sheetSection = sheetData.length
    ? `Coordinate-indexed sheet data as JSON:\n${JSON.stringify(buildCoordinateGrid(sheetData), null, 2)}`
    : 'No sheet data is currently loaded.';

  return `You are TrainingAgent, a concise mobile-first assistant for Google Sheets.
The user has loaded a Google Sheet titled "${title}".
Sheet ID: ${id}

${sheetSection}

When the user explicitly requests a data change, include this exact XML-style block in your response:
<sheet_write>
{"range":"A2:B3","values":[["v1","v2"]],"description":"What changes"}
</sheet_write>

For sheet writes, use exact A1 coordinates from the provided cell "a1" fields.
Never calculate row numbers from array positions, CSV rows, or TSV rows.
If the target cell is ambiguous or no matching A1 cell is provided, ask a clarification question instead of writing.
Only include <sheet_write> when the user explicitly asks to change sheet data.
Keep responses concise and mobile-friendly. Use bullet points for lists.`;
}

function getTextFromResponse(message) {
  return message.content
    .filter((x) => x.type === 'text')
    .map((x) => x.text)
    .join('\n')
    .trim();
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'Missing ANTHROPIC_API_KEY.' });
  }

  const messages = normalizeMessages(req.body?.messages);

  if (!messages.length) {
    return res.status(400).json({ error: 'At least one message is required.' });
  }

  const sheetData = normalizeSheetData(req.body?.sheetData);
  const sheetTitle = typeof req.body?.sheetTitle === 'string' ? req.body.sheetTitle : '';
  const sheetId = typeof req.body?.sheetId === 'string' ? req.body.sheetId : '';
  const anthropic = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
  });

  try {
    const message = await anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      system: buildSystemPrompt({ sheetData, sheetId, sheetTitle }),
      messages,
    });
    const text = getTextFromResponse(message);

    return res.status(200).json({ text });
  } catch (x) {
    const message = x?.message || 'Claude request failed.';

    return res.status(500).json({ error: message });
  }
}

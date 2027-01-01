// Local-only warm-up for an existing v2 plan. No provider credentials.
import { openReader } from '../src/finder/reader.js';
import { stageInputs } from '../src/finder/working.js';
const [w, workspace, r, output, ...rest] = process.argv.slice(2);
if (w !== '--workspace' || r !== '--working-root' || !output || rest.length)
  throw Error('Expected --workspace W --working-root PATH');
const { plan, id } = openReader(workspace);
if (plan.version !== 2) throw Error('Requires a v2 plan.');
await stageInputs({ plan, id, output, progress: (row) => console.log(JSON.stringify(row)) });

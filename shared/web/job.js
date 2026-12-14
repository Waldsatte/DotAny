// A job: the `dotany` command asked this tool for something only its page can do (dotany-base's job.rs says how the
// program runs then). The window is never shown. The shell opens the job's file with the tool's own `open` and `show`,
// then either saves it with the tool's own `save` (what Save As does) or calls the tool's `cfg.job[what]`, and answers.
//
// cfg.job, a tool's own:
//   { read(job, kit), info(job, kit), look(job, kit), …, bare: ['compress'] }
// `bare` names the jobs whose files are not documents for the tool to open (what Compress packs): nothing is opened.
// each answers a value (text, facts, the names of files it wrote) or throws a JobError. `kit` gives:
//   write(name, bytes)   a file into the job's folder, under a plain name; answers its path
//   path(name)           the path a file of that name has in the job's folder (for a tool's own save to write to)
//   pages(count)         the page numbers the job asked for (1-based, within count), or all of them
// A save job (`do: 'save'`) needs nothing of the tool's beyond what Save As uses: `args.format` names one of cfg.formats
// (by key or extension), `args.name` the file to write into the job's folder, `args.options` what the card's options
// would have chosen (the tool reads them in `job.prepare(job, fmt)` if it has any).
import { invoke } from '@tauri-apps/api/core';
import { pagesOf, formatOf } from './job-pages.js';

export { pagesOf, formatOf };

export class JobError extends Error {
  /** why: the family's word for what went wrong with the file (damaged, password, drm, unsupported, failed). */
  constructor(why, detail = '') {
    super(why);
    this.why = why;
    this.detail = detail;
  }
}

const sep = (dir) => (dir.includes('\\') ? '\\' : '/');

function kitFor(job) {
  return {
    write: (name, bytes) =>
      invoke('job_write', bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), {
        headers: { name: encodeURIComponent(name) },
      }),
    path: (name) => job.out + sep(job.out) + name,
    pages: (count) => pagesOf(job.args?.pages, count),
  };
}

// what a tool's open answers, in the job's few words; the tool's own word stays as the detail
const JOB_WORDS = ['damaged', 'password', 'drm', 'unsupported', 'toolarge', 'missing', 'unreadable'];
const NOT_TAKEN = ['refused', 'compressed', 'oldfbx', 'smallcif', 'nomol', 'nomain', 'nowmv', 'cantplay'];
function openFailure(r) {
  const s = r?.status || 'damaged';
  if (JOB_WORDS.includes(s)) return [s, r?.kind || ''];
  if (NOT_TAKEN.includes(s)) return ['unsupported', ''];
  return ['failed', s];
}

const fail = (why, detail) => invoke('job_failed', { why, detail: detail || null });

/** Runs the job the program was started on and ends the program. Never returns to the shell's usual start. */
/** shell.show: the shell's own way of putting an opened file in the window (opening.js's openDoc), so the tool sees
 *  the file as it would after Open. */
export async function runJob(job, cfg, shellShow) {
  try {
    if (!cfg.job && job.do !== 'save') throw new JobError('unsupported');
    if (cfg.job?.before) await cfg.job.before(job);
    // a job on files that aren't the tool's own documents (what Compress packs) opens nothing
    const bare = Array.isArray(cfg.job?.bare) && cfg.job.bare.includes(job.do);
    let r = null;
    if (!bare) {
      r = await cfg.open(job.file);
      if (!r || r.status !== 'ok') throw new JobError(...openFailure(r));
      if (shellShow) shellShow(r);
      else if (cfg.show) await cfg.show(r);
      if (cfg.job?.opened) await cfg.job.opened(job);
    }
    const kit = kitFor(job);
    let value;
    if (job.do === 'save') {
      const keys = cfg.formatsFor ? cfg.formatsFor(r) : Object.keys(cfg.formats || {});
      const fmt = formatOf(keys, cfg.formats, job.args?.format);
      if (!fmt) throw new JobError('unsupported', String(job.args?.format || ''));
      if (cfg.formatOff?.(fmt)) throw new JobError('unsupported', String(cfg.formatOff(fmt)));
      if (cfg.job?.prepare) await cfg.job.prepare(job, fmt);
      const saved = await cfg.save(kit.path(job.args.name), fmt);
      if (!saved || (saved.status !== 'saved' && saved.status !== 'copied'))
        throw new JobError('failed', saved?.kind || saved?.status || '');
      value = { saved: true };
    } else {
      const run = cfg.job[job.do];
      if (!run) throw new JobError('unsupported', job.do);
      value = await run(job, kit);
    }
    await invoke('job_done', { value: value ?? null });
  } catch (e) {
    await fail(e instanceof JobError ? e.why : 'failed', e instanceof JobError ? e.detail : String(e?.message || e));
  }
}

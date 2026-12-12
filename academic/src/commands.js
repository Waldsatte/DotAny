// The commands offered while a `\` is being typed. Each is CodeMirror's snippet text: `${}` is a box Tab moves to,
// `${1:x}` one that starts with x in it. In snippet text `\{` is a plain brace, so a brace that keeps its backslash
// is written `\\{` (and so `\\\\{` in a JS string). Beside a symbol stands what it draws, so the list needs no words of its own.
const S = (name, body, sign) => [name, body, sign || ''];

const STRUCTURE = [
  S('\\section', '\\section{${}}'),
  S('\\subsection', '\\subsection{${}}'),
  S('\\subsubsection', '\\subsubsection{${}}'),
  S('\\chapter', '\\chapter{${}}'),
  S('\\paragraph', '\\paragraph{${}}'),
  S('\\section*', '\\section*{${}}'),
  S('\\label', '\\label{${}}'),
  S('\\ref', '\\ref{${}}'),
  S('\\eqref', '\\eqref{${}}'),
  S('\\cite', '\\cite{${}}'),
  S('\\caption', '\\caption{${}}'),
  S('\\footnote', '\\footnote{${}}'),
  S('\\input', '\\input{${}}'),
  S('\\include', '\\include{${}}'),
  S('\\includegraphics', '\\includegraphics[width=${1:0.8}\\linewidth]{${2}}'),
  S('\\usepackage', '\\usepackage{${}}'),
  S('\\documentclass', '\\documentclass{${}}'),
  S('\\title', '\\title{${}}'),
  S('\\author', '\\author{${}}'),
  S('\\date', '\\date{${}}'),
  S('\\maketitle', '\\maketitle'),
  S('\\tableofcontents', '\\tableofcontents'),
  S('\\bibliography', '\\bibliography{${}}'),
  S('\\bibliographystyle', '\\bibliographystyle{${}}'),
  S('\\addbibresource', '\\addbibresource{${}}'),
  S('\\printbibliography', '\\printbibliography'),
  S('\\item', '\\item ${}'),
  S('\\emph', '\\emph{${}}'),
  S('\\textbf', '\\textbf{${}}'),
  S('\\textit', '\\textit{${}}'),
  S('\\texttt', '\\texttt{${}}'),
  S('\\underline', '\\underline{${}}'),
  S('\\url', '\\url{${}}'),
  S('\\href', '\\href{${1}}{${2}}'),
  S('\\newcommand', '\\newcommand{\\${1}}{${2}}'),
  S('\\centering', '\\centering'),
  S('\\toprule', '\\toprule'),
  S('\\midrule', '\\midrule'),
  S('\\bottomrule', '\\bottomrule'),
  S('\\hline', '\\hline'),
  S('\\newpage', '\\newpage'),
  S('\\clearpage', '\\clearpage'),
  S('\\noindent', '\\noindent'),
  S('\\quad', '\\quad', '␣'),
  S('\\qquad', '\\qquad', '␣␣'),
];

const MATH = [
  S('\\frac', '\\frac{${1}}{${2}}', 'a⁄b'),
  S('\\dfrac', '\\dfrac{${1}}{${2}}', 'a⁄b'),
  S('\\tfrac', '\\tfrac{${1}}{${2}}', 'a⁄b'),
  S('\\sqrt', '\\sqrt{${}}', '√'),
  S('\\sum', '\\sum_{${1}}^{${2}}', '∑'),
  S('\\prod', '\\prod_{${1}}^{${2}}', '∏'),
  S('\\int', '\\int_{${1}}^{${2}}', '∫'),
  S('\\iint', '\\iint', '∬'),
  S('\\oint', '\\oint', '∮'),
  S('\\lim', '\\lim_{${1} \\to ${2}}', 'lim'),
  S('\\infty', '\\infty', '∞'),
  S('\\partial', '\\partial', '∂'),
  S('\\nabla', '\\nabla', '∇'),
  S('\\cdot', '\\cdot', '·'),
  S('\\times', '\\times', '×'),
  S('\\div', '\\div', '÷'),
  S('\\pm', '\\pm', '±'),
  S('\\mp', '\\mp', '∓'),
  S('\\leq', '\\leq', '≤'),
  S('\\geq', '\\geq', '≥'),
  S('\\neq', '\\neq', '≠'),
  S('\\approx', '\\approx', '≈'),
  S('\\equiv', '\\equiv', '≡'),
  S('\\sim', '\\sim', '∼'),
  S('\\propto', '\\propto', '∝'),
  S('\\ll', '\\ll', '≪'),
  S('\\gg', '\\gg', '≫'),
  S('\\in', '\\in', '∈'),
  S('\\notin', '\\notin', '∉'),
  S('\\subset', '\\subset', '⊂'),
  S('\\subseteq', '\\subseteq', '⊆'),
  S('\\cup', '\\cup', '∪'),
  S('\\cap', '\\cap', '∩'),
  S('\\forall', '\\forall', '∀'),
  S('\\exists', '\\exists', '∃'),
  S('\\to', '\\to', '→'),
  S('\\rightarrow', '\\rightarrow', '→'),
  S('\\leftarrow', '\\leftarrow', '←'),
  S('\\Rightarrow', '\\Rightarrow', '⇒'),
  S('\\Leftrightarrow', '\\Leftrightarrow', '⇔'),
  S('\\mapsto', '\\mapsto', '↦'),
  S('\\ldots', '\\ldots', '…'),
  S('\\cdots', '\\cdots', '⋯'),
  S('\\vdots', '\\vdots', '⋮'),
  S('\\ddots', '\\ddots', '⋱'),
  S('\\left(', '\\left( ${} \\right)', '( )'),
  S('\\left[', '\\left[ ${} \\right]', '[ ]'),
  S('\\left\\{', '\\left\\\\{ ${} \\right\\\\}', '{ }'),
  S('\\mathrm', '\\mathrm{${}}'),
  S('\\mathbf', '\\mathbf{${}}'),
  S('\\mathit', '\\mathit{${}}'),
  S('\\mathcal', '\\mathcal{${}}', '𝒜'),
  S('\\mathbb', '\\mathbb{${}}', 'ℝ'),
  S('\\boldsymbol', '\\boldsymbol{${}}'),
  S('\\text', '\\text{${}}'),
  S('\\operatorname', '\\operatorname{${}}'),
  S('\\vec', '\\vec{${}}', 'a⃗'),
  S('\\hat', '\\hat{${}}', 'â'),
  S('\\bar', '\\bar{${}}', 'ā'),
  S('\\dot', '\\dot{${}}', 'ȧ'),
  S('\\ddot', '\\ddot{${}}', 'ä'),
  S('\\tilde', '\\tilde{${}}', 'ã'),
  S('\\overline', '\\overline{${}}'),
  S('\\underbrace', '\\underbrace{${1}}_{${2}}'),
  S('\\sin', '\\sin'),
  S('\\cos', '\\cos'),
  S('\\tan', '\\tan'),
  S('\\log', '\\log'),
  S('\\ln', '\\ln'),
  S('\\exp', '\\exp'),
  S('\\max', '\\max'),
  S('\\min', '\\min'),
  S('\\arg', '\\arg'),
  S('\\det', '\\det'),
];

const GREEK =
  'alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi ϕ varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω'
    .split(' ')
    .reduce((a, w, i, all) => (i % 2 ? a : [...a, S('\\' + w, '\\' + w, all[i + 1])]), []);

export const COMMANDS = [...STRUCTURE, ...MATH, ...GREEK];

// the commands a project makes for itself: \newcommand{\name}[n]{...} and \DeclareMathOperator{\name}{...}
export function ownCommands(texts) {
  const out = new Map();
  for (const t of texts) {
    for (const m of t.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z]+)\}?\s*(?:\[(\d)\])?/g)) {
      const n = +(m[2] || 0);
      out.set(m[1], S('\\' + m[1], '\\' + m[1] + Array.from({ length: n }, (_, i) => `{\${${i + 1}}}`).join('')));
    }
    for (const m of t.matchAll(/\\DeclareMathOperator\*?\s*\{\\([A-Za-z]+)\}/g))
      out.set(m[1], S('\\' + m[1], '\\' + m[1]));
  }
  return [...out.values()];
}

// Style guide controls: theme switch and team color preview.
import { applyTeamColor, refreshTeamColors } from './color.js';

const root = document.documentElement;
const board = document.getElementById('sg-board');
document.getElementById('sg-theme').addEventListener('change', e => {
  const v = e.target.value;
  if (v === 'system') delete root.dataset.theme; else root.dataset.theme = v;
  refreshTeamColors();
});
const picker = document.getElementById('sg-team');
const presets = document.getElementById('sg-presets');
function setTeam(hex) { picker.value = hex || '#1f3a5f'; applyTeamColor(board, hex); }
picker.addEventListener('input', e => setTeam(e.target.value));
presets.addEventListener('click', e => {
  const b = e.target.closest('[data-hex]');
  if (b) setTeam(b.dataset.hex || null);
});

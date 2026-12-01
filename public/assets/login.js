const password = document.querySelector('#password');
const toggle = document.querySelector('.toggle');

if (password && toggle) {
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const reveal = password.type === 'password';
    password.type = reveal ? 'text' : 'password';
    toggle.textContent = reveal ? 'Ocultar' : 'Mostrar';
  });
}

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  const prompt = form.dataset.confirm;
  if (prompt && !window.confirm(prompt)) {
    event.preventDefault();
  }
});

for (const checkbox of document.querySelectorAll('input[data-null-toggle]')) {
  const target = document.getElementById(checkbox.dataset.nullToggle);
  if (!target) continue;

  const sync = () => {
    target.disabled = checkbox.checked;
    if (checkbox.checked) {
      target.removeAttribute('required');
    }
  };

  sync();
  checkbox.addEventListener('change', sync);
}

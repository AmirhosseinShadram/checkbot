{
  function setAppearance(name, attribute, key, fallback, allowed) {
    const settings = document.documentElement.dataset;
    let choice = fallback;
    try {
      const saved = localStorage.getItem(key);
      if (allowed.includes(saved)) choice = saved;
    } catch {
      // The preference still works for the current page without storage.
    }
    settings[attribute] = choice;
    document.addEventListener('DOMContentLoaded', () => {
      for (const option of document.querySelectorAll('input[name="' + name + '"]')) {
        option.checked = option.value === choice;
        option.addEventListener('change', () => {
          settings[attribute] = option.value;
          try {
            localStorage.setItem(key, option.value);
          } catch {
            // Keep the preference for the current page.
          }
        });
      }
    });
  }

  setAppearance('appearance', 'theme', 'checkbot-theme', 'night', ['day', 'night']);
  setAppearance('text-size', 'textSize', 'checkbot-text-size', 'medium', ['small', 'medium', 'large']);
}

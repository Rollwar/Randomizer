import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { AppComponent } from './app/app.component';

const THEMES = ['default', 'green', 'purple', 'black', 'orange', 'red', 'gray'];

try {
  const t = localStorage.getItem('randomizer:theme');
  if (t && THEMES.includes(t)) {
    document.documentElement.setAttribute('data-theme', t);
  }
} catch { /* хранилище недоступно — палитра по умолчанию */ }

bootstrapApplication(AppComponent, {
  providers: [provideHttpClient()]
}).catch(err => console.error(err));
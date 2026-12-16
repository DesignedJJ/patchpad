import { createRoot } from 'react-dom/client';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/400-italic.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';
import './styles.css';
import App from './App';
import { setEditorDark } from './editorSetup';
import { applyTheme, getTheme, loadThemeId } from './themes';

// Apply the saved theme before the first paint, so a light theme never flashes dark.
const theme = getTheme(loadThemeId(localStorage));
applyTheme(document.documentElement, theme);
setEditorDark(theme.dark);

createRoot(document.getElementById('root')!).render(<App />);

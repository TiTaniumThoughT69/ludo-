import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

const win = window as Window & {
  Capacitor?: { isNativePlatform?: () => boolean };
  LudoNative?: { isNativeAndroid?: () => boolean };
};

const isNativeApp = Boolean(
  win.LudoNative?.isNativeAndroid?.() || win.Capacitor?.isNativePlatform?.()
);

if (!isNativeApp) {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(<App />);

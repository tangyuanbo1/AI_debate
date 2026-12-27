
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { LoginGate } from './components/LoginGate';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <LoginGate>{(username, logout) => <App username={username} logout={logout} />}</LoginGate>
  </React.StrictMode>
);

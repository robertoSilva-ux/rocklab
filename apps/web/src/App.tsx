import { useEffect, useState } from 'react';
import { LibraryPage } from './pages/LibraryPage';
import { PlayerPage } from './pages/PlayerPage';
import { SongPage } from './pages/SongPage';
import { EditPage } from './pages/EditPage';

export interface NavProps {
  navigate: (to: string) => void;
}

function useRoute(): { path: string; navigate: (to: string) => void } {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = (to: string) => {
    window.history.pushState({}, '', to);
    setPath(to);
  };
  return { path, navigate };
}

export function App() {
  const { path, navigate } = useRoute();
  const player = /^\/songs\/([^/]+)\/player\/?$/.exec(path);
  const edit = /^\/songs\/([^/]+)\/edit\/?$/.exec(path);
  const m = /^\/songs\/([^/]+)\/?$/.exec(path);
  return (
    <div className="app">
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
        >
          <span className="brand-mark">🎸</span> RockLab
        </a>
        <span className="brand-sub">estúdio de estudo pessoal — YouTube → guitarra → tablatura, cifra e letra</span>
      </header>
      <main className="content">
        {player ? (
          <PlayerPage id={decodeURIComponent(player[1]!)} navigate={navigate} />
        ) : edit ? (
          <EditPage id={decodeURIComponent(edit[1]!)} navigate={navigate} />
        ) : m ? (
          <SongPage id={decodeURIComponent(m[1]!)} navigate={navigate} />
        ) : (
          <LibraryPage navigate={navigate} />
        )}
      </main>
    </div>
  );
}

import React, { useState } from 'react';
import { WorkspaceProfile } from '../types';

interface WelcomeScreenProps {
  workspaces: WorkspaceProfile[];
  initialWorkspaceId: string;
  onContinue: (workspaceId: string) => void;
  onCreateAccount: () => void;
}

const LANGUAGES = [
  'Afrikaans',
  'azərbaycan',
  'bosanski',
  'català',
  'Cymraeg',
  'Čeština',
  'Dansk',
  'Deutsch',
  'eesti',
  'English (United Kingdom)',
  'English (United States)',
  'Español (España)',
  'Español (Latinoamérica)',
  'euskara',
  'Filipino',
  'Français (Canada)',
  'Français (France)',
  'Gaeilge',
  'galego',
  'Hrvatski',
  'Indonesia',
  'isiZulu',
  'íslenska',
  'Italiano',
  'Kiswahili',
  'latviešu',
  'lietuvių',
  'magyar',
  'Melayu',
  'Nederlands',
  'norsk',
  'o‘zbek',
  'polski',
  'Português (Brasil)',
  'Português (Portugal)',
  'română',
  'shqip',
  'Slovenčina',
  'slovenščina',
  'srpski (latinica)',
  'Suomi',
  'Svenska',
  'Tiếng Việt',
  'Türkçe',
  'Ελληνικά',
  'беларуская',
  'български',
  'кыргызча',
  'қазақ тілі',
  'македонски',
  'монгол',
  'Русский',
  'српски (ћирилица)',
  'Українська',
  'ქართული',
  'հայերեն',
  'עברית',
  'اردو',
  'العربية',
  'فارسی',
  'አማርኛ',
  'नेपाली',
  'मराठी',
  'हिन्दी',
  'অসমীয়া',
  'বাংলা',
  'ਪੰਜਾਬੀ',
  'ગુજરાતી',
  'ଓଡ଼ିଆ',
  'தமிழ்',
  'తెలుగు',
  'ಕನ್ನಡ',
  'മലയാളം',
  'සිංහල',
  'ไทย',
  'ລາວ',
  'မြန်မာ',
  'ខ្មែរ',
  '한국어',
  '中文（香港）',
  '日本語',
  '简体中文',
  '繁體中文',
];

const BRAND_MARK_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='4' fill='%231a73e8'/%3E%3Cpath d='M4 7l8 5 8-5M5 6h14a1 1 0 011 1v10a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1z' fill='none' stroke='%23ffffff' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E";

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  workspaces,
  initialWorkspaceId,
  onContinue,
  onCreateAccount,
}) => {
  const [email, setEmail] = useState('');
  const [feedback, setFeedback] = useState('');

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();
    const workspace = normalizedEmail
      ? workspaces.find((item) => item.email.toLowerCase() === normalizedEmail)
      : workspaces.find((item) => item.id === initialWorkspaceId);

    if (!workspace) {
      setFeedback('Tato adresa nemá místní pracovní prostor. Vytvořte nový, nebo vyberte uložený účet.');
      return;
    }

    onContinue(workspace.id);
  };

  return (
    <div className="welcome-screen">
      <main className="welcome-main">
        <div className="welcome-card">
          <div className="welcome-card-content">
            <div className="welcome-brand" aria-label="OpenMail Workspace">
              <img className="welcome-brand-mark" src={BRAND_MARK_DATA_URI} alt="" width={24} height={24} />
              <span>OpenMail</span>
            </div>
            <h1 id="welcome-title">Přihlaste se</h1>
            <p className="welcome-description">
              k účtu OpenMail a pokračujte do své pošty. Účet bude k dispozici v tomto prohlížeči pro další aplikace.
            </p>

            <form className="welcome-form" aria-label="Výběr pracovního prostoru" onSubmit={handleSubmit}>
              <section className="welcome-form-section" aria-label="Místní účet">
                <input
                  id="welcome-email"
                  className="welcome-email"
                  type="text"
                  autoComplete="email"
                  aria-label="E-mail nebo telefon"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setFeedback('');
                  }}
                />
                <button
                  className="welcome-text-link welcome-recovery"
                  type="button"
                  onClick={() => setFeedback('Zadejte e-mail, který patří k místnímu pracovnímu prostoru.')}
                >
                  Zapomněli jste e-mail?
                </button>
              </section>
              <p className="welcome-note">
                Není to váš počítač? Otevřete v anonymním okně v režimu hosta.{' '}
                <button
                  className="welcome-text-link"
                  type="button"
                  onClick={() => setFeedback('Ukázkové zprávy a pracovní data zůstávají v tomto prohlížeči.')}
                >
                  Další informace o pracovním prostoru
                </button>
              </p>
              {feedback && <p className="welcome-feedback" role="status">{feedback}</p>}
              <div className="welcome-actions">
                <button className="welcome-text-link" type="button" onClick={onCreateAccount}>
                  Vytvořit účet
                </button>
                <button className="welcome-next" type="submit">Další</button>
              </div>
            </form>
          </div>
        </div>
      </main>

      <footer className="welcome-footer">
        <form className="welcome-language-form">
          <label className="welcome-sr-only" htmlFor="welcome-language">Jazyk</label>
          <select id="welcome-language" className="welcome-language" defaultValue="Čeština">
            {LANGUAGES.map((language) => <option key={language}>{language}</option>)}
          </select>
        </form>
        <ul className="welcome-footer-nav" aria-label="Informace">
          <li><button type="button" onClick={() => setFeedback('Ukázkové zprávy se nikam neodesílají.')}>Nápověda</button></li>
          <li><button type="button" onClick={() => setFeedback('Data zůstávají v místním prohlížeči.')}>Ochrana soukromí</button></li>
          <li><button type="button" onClick={() => setFeedback('OpenMail je místní ukázka bez připojeného poštovního serveru.')}>Podmínky</button></li>
        </ul>
      </footer>
    </div>
  );
};

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from './en.json'

// English is the only bundled locale for now - this just makes translations possible later
// (per the issue), not a claim that any are shipped yet. Adding a new language is: drop a
// <locale>.json with the same key shape here, then add it to `resources`.
void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false }
})

export { i18n }

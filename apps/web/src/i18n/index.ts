import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { enGB } from './en-GB'

void i18next.use(initReactI18next).init({
  lng: 'en-GB',
  fallbackLng: 'en-GB',
  resources: {
    'en-GB': {
      translation: enGB,
    },
  },
  interpolation: {
    escapeValue: false,
  },
})

export default i18next

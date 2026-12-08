# Mentor Juris

SaaS pour étudiants en droit : un coach (Professeur Marlowe) qui suit l'étudiant jusqu'au partiel. Une consigne par jour, calendrier central, jour manqué visible. Fiches, cas pratiques, QCM : exercices secondaires prescrits par le coach.

## Fichiers
- index.html : l'app (React 18 UMD + htm + Tailwind CDN, un seul fichier)
- landing.html : page d'accueil statique + liste d'attente Formspree (https://formspree.io/f/xeagaqaa)
- api/corriger.js, api/signup.js, api/supprimer-compte.js : fonctions Vercel
- focus/ : pas à toi, ne pas modifier
- Déploiement : push sur GitHub, Vercel déploie tout seul
- Données : Supabase (Paris), table user_kv avec RLS. Modèles : claude-sonnet-5-5 et claude-haiku-5-5. Budget API plafonné à 10 $/mois.

## Règles
- Pas de faux chiffre, compteur ou rareté. Rien que le produit ne fait pas encore (pas de notifications téléphone, pas de paiement).
- Les textes légaux de landing.html (mentions, confidentialité) ne sont jamais reformulés.
- Le lien en bio TikTok va vers /landing.html, jamais vers un lien ?invite=.
- Aucune clé API ou secret dans le repo (les clés Anthropic sont dans les variables d'environnement Vercel).
- Design : style de la version du 1er décembre (d60e5ee) : fond #0b0f15, accent or #d2ad63, titres et texte en police système, cartes en aplat à filet fin, lueur dorée autour de la carte du coach, lignes dorées verticales discrètes en fond. Pas d'emoji, pas de dégradé violet. Contrastes AA. Utilise /hallmark audit pour le design et emil-design-eng pour la finition.
- Teste sur mobile (390px) et bureau (1280px), sans défilement horizontal, avant de dire que c'est fini.
- Réponses courtes. Ne change que ce qui est demandé.

## À faire
- Appliquer la revue de finition Emil sur l'app.
- Lire l'erreur réelle de « Échec de la génération » dans l'explication des QCM (cause inconnue).
- Corriger le nom du mentor tronqué sur petit téléphone.
- Plus tard, seulement après 10 testeurs actifs et 5 « oui » à environ 6 €/mois : paiement et tarif.

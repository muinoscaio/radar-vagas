# Radar de Vagas

> **Local-first open-source job finder & application tracker** — searches public LinkedIn Jobs, official ATS boards (Greenhouse, Lever, Ashby), remote job APIs, and custom career URLs/RSS feeds directly from your machine, with zero login required and zero data leaving your computer.

Ferramenta **100% local e gratuita** para centralizar a busca de vagas e acompanhar suas candidaturas num só lugar — sem planilhas soltas, sem precisar dar senha do LinkedIn para ninguém e sem risco para sua conta.

![Radar de Vagas — Modo Escuro](docs/preview.png)

<details>
<summary>Ver no Modo Claro</summary>

![Radar de Vagas — Modo Claro](docs/preview-light.png)

</details>

---

## O que ela faz

- **Busca no LinkedIn (público, sem login):** pesquisa vagas públicas usando suas palavras-chave, localidade (ex.: `Curitiba, Paraná, Brasil` ou `Brasil`), modalidade (`Remoto`, `Híbrido`, `Presencial`) e período (`24h`, `7 dias`, `30 dias`) — e ainda oferece atalhos prontos para abrir a mesma busca no seu LinkedIn logado (incluindo filtro *Easy Apply*).
- **Integrações diretas com ATS (APIs públicas oficiais):**
  - **Greenhouse** (`boards-api.greenhouse.io`)
  - **Lever** (`api.lever.co`)
  - **Ashby** (`api.ashbyhq.com`)
  - **Portais remotos abertos:** Remotive, Jobicy, Himalayas, RemoteOK e Arbeitnow.
- **Crawler leve para qualquer URL ou RSS:** adicione páginas de carreiras de empresas ou feeds RSS/Atom — o crawler extrai `schema.org/JobPosting` (JSON-LD), itens RSS/Atom ou links de vagas automaticamente.
- **Filtro inteligente e score de aderência (0–100%):** você define as palavras-chave desejadas, palavras para excluir (ex.: `Estágio`, `C#`, `.NET`) e localidade; o painel pontua e deduplica as vagas preservando o histórico das que você já salvou ou se candidatou.
- **Ações prontas em cada vaga:**
  - **Candidatar-se ↗:** abre direto o link da vaga/aplicação.
  - **Enviar e-mail / Pitch ✉:** detecta automaticamente e-mails de recrutamento na descrição da vaga (ou aceita o e-mail que você informar) e abre seu cliente de e-mail (`mailto:`) já com **assunto** e **mensagem personalizada** preenchidos — ou copia o pitch em 1 clique para colar no LinkedIn/formulário.
  - **Carregar detalhes:** para vagas do LinkedIn, busca a descrição completa sob demanda, extrai e-mails e links externos de candidatura e recalcula o score.
- **Interface renovada com Modo Escuro (padrão) e Modo Claro:** alternância em 1 clique no topo (com persistência local e zero flash ao recarregar), cards de resumo clicáveis para filtrar por etapa, contador de resultados e layout responsivo para desktop e mobile.
- **Acompanhamento completo:** status (`Nova`, `Salva`, `Candidatada`, `Entrevista`, `Recusada`, `Ignorada`), anotações, adição manual de vagas (Gupy, Sólides, Recrutei, indicações) e exportação para **CSV**.

---

## Como funciona a busca por baixo dos panos?

```mermaid
flowchart LR
  UI["Painel Local (http://127.0.0.1:3333)"] --> API["Servidor Node.js + TypeScript"]
  API --> LI["LinkedIn Público (/jobs/search HTML)"]
  API --> ATS["APIs Oficiais: Greenhouse · Lever · Ashby"]
  API --> BOARDS["APIs Remotas: Remotive · Jobicy · Himalayas · RemoteOK · Arbeitnow"]
  API --> CRAWL["Crawler Leve: JSON-LD JobPosting · RSS/Atom · Links"]
  LI & ATS & BOARDS & CRAWL --> SCORE["Filtro + Exclusão + Score + Deduplicação"]
  SCORE --> STORE["data/state.json (100% local, no .gitignore)"]
```

### Por que o LinkedIn funciona sem risco de bloqueio de conta?
O buscador **não usa login, cookies nem automação de navegador** na sua conta do LinkedIn. Ele lê apenas as páginas públicas de pesquisa (`/jobs/search`), respeitando limites de requisição. Se o LinkedIn limitar temporariamente (`HTTP 429`), o painel avisa na hora e disponibiliza os botões **"Abrir busca no LinkedIn ↗"** e **"LinkedIn Easy Apply ↗"** já montados com seus filtros exatos.

---

## Como rodar em 30 segundos

### Pré-requisitos
- **Node.js 22.12+** ([nodejs.org](https://nodejs.org/))

### Passo a passo

```bash
# 1. Clone o repositório
git clone https://github.com/muinoscaio/radar-vagas.git
cd radar-vagas

# 2. Instale as dependências (apenas ferramentas de build/teste em dev — zero dependências pesadas em runtime)
npm install

# 3. Compile e inicie o painel local
npm start
```

Depois, abra no navegador:

```text
http://127.0.0.1:3333
```

> Para desenvolvimento com reload automático: `npm run dev`
> Para trocar a porta: copie `.env.example` para `.env` e ajuste `PORT=3333`.

---

## Guia rápido de uso

1. **Aba `Palavras-chave & Filtros`:**
   - Informe sua stack principal (ex.: `Node.js, TypeScript, React, PHP`).
   - Informe termos que quer evitar (ex.: `Estágio, Java, C#, .NET`).
   - Defina sua localidade (ex.: `Curitiba, Paraná, Brasil` ou `Brasil`) e modalidades (`Remoto`, `Híbrido`, `Presencial`).
   - Clique em **Salvar e buscar vagas agora**.
2. **Aba `Fontes & URLs`:**
   - Ative ou pause qualquer fonte já cadastrada.
   - Para adicionar novas empresas do **Greenhouse**, **Lever** ou **Ashby**: abra uma vaga da empresa no site dela — o nome logo após a barra é o slug (ex.: `job-boards.greenhouse.io/ebanx` → slug `ebanx`). Você também pode colar a URL completa do board.
   - Para adicionar **qualquer outro site ou feed RSS**, escolha `URL Customizada / Página de Carreiras / RSS` e cole a URL.
3. **Aba `Meu Perfil & E-mail` (ou direto no modal da vaga):**
   - Preencha seu nome, cargo, **portfólio/GitHub**, **LinkedIn**, **telefone/WhatsApp** e e-mail — você pode preencher na aba de perfil ou **diretamente na janela de mensagem de qualquer vaga**, que atualiza o texto ao vivo e salva automaticamente para as próximas vagas.
   - Personalize o template usando `{{vaga}}`, `{{empresa}}`, `{{nome}}`, `{{cargo}}`, `{{email}}`, `{{telefone}}`, `{{portfolio}}` e `{{linkedin}}` (campos vazios são omitidos automaticamente).
4. **Aba `Painel de Vagas`:**
   - Filtre por status, fonte, modalidade ou texto.
   - Clique em **Carregar detalhes** para ler a descrição completa (e detectar e-mails automaticamente).
   - Use **Candidatar-se ↗** ou **Enviar e-mail / Pitch ✉** e atualize o status para acompanhar seu funil.
   - Use **+ Vaga manual** para registrar vagas de portais com login próprio (como Gupy, Sólides, Recrutei) ou indicações.

---

## Privacidade e segurança

- **100% local:** o servidor escuta apenas em `127.0.0.1` por padrão.
- **Zero vazamento no Git:** todos os seus dados (vagas, filtros, anotações e perfil) ficam em `data/state.json`, que já está no `.gitignore`.
- **Zero telemetria e zero credenciais:** nenhuma senha, cookie ou chave de API é pedida ou enviada a terceiros.
- **Sanitização:** URLs passam por validação estrita (`http:`/`https:`), bloqueando links `javascript:` ou scripts injetados.

---

## Testes

```bash
npm run typecheck
npm test
```

---

## Estrutura do projeto

```text
radar-vagas/
├── src/
│   ├── connectors/
│   │   ├── linkedin.ts      # Busca pública do LinkedIn + carregamento de detalhes
│   │   ├── ats.ts           # APIs públicas Greenhouse, Lever e Ashby
│   │   ├── boards.ts        # APIs públicas Remotive, Jobicy, Himalayas, RemoteOK, Arbeitnow
│   │   ├── customUrl.ts     # Crawler leve (JSON-LD JobPosting, RSS/Atom, links)
│   │   └── index.ts         # Orquestrador de varredura com deduplicação
│   ├── core/
│   │   ├── types.ts         # Tipos do domínio
│   │   ├── text.ts          # Limpeza HTML, detecção de modalidade, extração de e-mail
│   │   ├── scorer.ts        # Matching de palavras-chave, exclusões e pontuação
│   │   ├── defaults.ts      # Fontes iniciais e configuração padrão limpa
│   │   └── store.ts         # Persistência atômica em data/state.json + exportação CSV
│   └── server.ts            # Servidor HTTP local + REST API (zero deps externas)
├── public/
│   ├── index.html           # Interface web do painel
│   ├── styles.css           # Estilo responsivo (temas escuro e claro com contraste WCAG AA)
│   └── app.js               # Lógica da interface
├── tests/
│   └── core.test.ts         # Testes unitários e de integração (Vitest)
├── .env.example
├── .gitignore
├── LICENSE
└── README.md
```

---

## Licença

MIT — use, modifique e compartilhe livremente.

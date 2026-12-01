# Digital Store Pro

Plataforma completa para venda e entrega automática de produtos digitais (arquivos ZIP/EXE/PDF, chaves de licença ou ambos), pronta para abrir no VS Code e executar localmente sem precisar de compilador C++.

## Como rodar no VS Code
1. Extraia o ZIP e abra a pasta `digital-store-pro` no VS Code.
2. Copie `.env.example` para `.env` e ajuste `ADMIN_TOKEN`.
3. No terminal integrado do VS Code, execute:
```powershell
npm install
npm run seed
npm start
```
4. Acesse:
- Loja: `http://localhost:3000`
- Painel Admin: `http://localhost:3000/admin.html`

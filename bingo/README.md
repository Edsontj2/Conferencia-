# Bingo

Bingo de 75 bolas para rodar no seu computador, com cartelas distribuídas por QR Code.

1. Instale o Node.js (20 ou mais novo).
2. Nesta pasta: `npm install` e depois `npm start`.
3. Abra `http://localhost:3000` no computador: é a tela do organizador.
4. Com os celulares no mesmo Wi-Fi, cada pessoa lê o QR Code, escreve o nome e recebe uma cartela só dela.

- Deixe a tela do organizador aberta: é nela que o jogo fica salvo (dá para recarregar sem perder nada).
- O bingo é conferido pelo servidor contra as bolas sorteadas.
- Celular não abre? Libere o Node no firewall e confira se o Wi-Fi não é uma rede de convidados.
  Se o QR mostrar o endereço errado, inicie com `BINGO_ENDERECO=http://SEU_IP:3000`
  (variável de ambiente) definido. Para trocar a porta, use `PORT`.

## Servidor de teste na Vercel

Projeto separado do EscalaBus, com Root Directory `bingo` e sem deploy automático. Precisa da
variável `BINGO_CHAVE` (texto aleatório que assina as cartelas; trocar invalida as já distribuídas).
O estado fica no Runtime Cache, sem banco de dados.

Testes: `npm test`.

## Versão só para celular

`celular/` é uma página sem servidor, publicada como artefato no Claude: cada aparelho gera a própria
cartela, o organizador (`#organizador`) sorteia e confere o ganhador pelo código de 6 letras.

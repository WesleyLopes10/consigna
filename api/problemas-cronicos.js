module.exports = async (req,res) => {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const {model,year} = req.body || {};
  if (typeof model !== 'string' || !model.trim() || model.length > 130 ||
      (year != null && !/^\d{4}$/.test(String(year)))) return res.status(400).end();
  const crawlKey = process.env.FIRECRAWL_API_KEY;
  const openAiKey = process.env.OPENAI_API_KEY;
  if (!crawlKey || !openAiKey) return res.status(503).json({error:'Configure Firecrawl e OpenAI no servidor.'});
  try {
    const query = `${model.trim()} ${year || ''} Brasil problemas recorrentes defeitos recalls`;
    const searched = await fetch('https://api.firecrawl.dev/v2/search',{
      method:'POST',headers:{Authorization:'Bearer '+crawlKey,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(30000),
      body:JSON.stringify({query,limit:8,sources:[{type:'web'}],country:'BR',location:'Brasil',
        scrapeOptions:{formats:['markdown'],onlyMainContent:true},timeout:25000})
    });
    if (!searched.ok) return res.status(502).json({error:'O Firecrawl não conseguiu pesquisar fontes para este modelo.'});
    const firecrawl = await searched.json();
    if (firecrawl.success === false) return res.status(502).json({error:'O Firecrawl não conseguiu pesquisar fontes para este modelo.'});
    const pages = (firecrawl.data?.web || []).flatMap(item => {
      try {
        const url = new URL(item.url);
        if (!['http:','https:'].includes(url.protocol)) return [];
        const content = String(item.markdown || item.description || '').slice(0,7000);
        if (!content.trim()) return [];
        return [{title:String(item.title || url.hostname).slice(0,240),url:url.href,content}];
      } catch { return []; }
    }).slice(0,8);
    if (!pages.length) return res.status(200).json({report:'O Firecrawl não encontrou fontes com conteúdo suficiente para analisar este modelo.',sources:[]});

    const response = await fetch('https://api.openai.com/v1/responses',{
      method:'POST',headers:{Authorization:'Bearer '+openAiKey,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(25000),
      body:JSON.stringify({model:'gpt-4.1-mini',store:false,max_output_tokens:1200,
        instructions:'Interprete somente os resultados fornecidos pelo Firecrawl. Não use ferramentas de busca, navegação, conhecimento externo nem invente dados. Em português, escreva até cinco tópicos curtos sobre problemas recorrentes e recalls para o modelo e ano solicitados. Separe recalls oficiais de relatos de proprietários. Não afirme que o veículo consultado apresenta defeitos nem que um recall se aplica à unidade. Se não houver evidência suficiente, diga isso. Ao final de cada afirmação, cite os índices das fontes entre colchetes, por exemplo [1] ou [1][3]. Retorne os índices das fontes realmente utilizadas.',
        input:JSON.stringify({model:model.trim(),year:year || '',firecrawlResults:pages.map((page,index)=>({index:index+1,...page}))}),
        text:{format:{type:'json_schema',name:'vehicle_issues',strict:true,schema:{type:'object',properties:{report:{type:'string'},sourceIndexes:{type:'array',items:{type:'integer'}}},required:['report','sourceIndexes'],additionalProperties:false}}}})
    });
    if (!response.ok) return res.status(502).json({error:'Não foi possível interpretar os resultados do Firecrawl.'});
    const result = await response.json();
    const text = result.output?.flatMap(item=>item.content || []).find(item=>item.type==='output_text')?.text;
    const parsed = JSON.parse(text || '{}');
    if (typeof parsed.report !== 'string' || !parsed.report.trim() || !Array.isArray(parsed.sourceIndexes) ||
        !parsed.sourceIndexes.every(index=>Number.isInteger(index) && index>=1 && index<=pages.length)) {
      return res.status(502).json({error:'A análise das fontes retornou um resultado inválido.'});
    }
    const indexes = [...new Set(parsed.sourceIndexes)];
    const sources = indexes.map(index=>pages[index-1]).map(({url,title})=>[url,title]);
    return res.status(200).json({report:parsed.report.trim(),sources});
  } catch (error) {
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return res.status(timeout ? 504 : 502).json({error:timeout ? 'A busca no Firecrawl ou a análise excedeu o tempo limite.' : 'Não foi possível concluir a pesquisa com fontes.'});
  }
};

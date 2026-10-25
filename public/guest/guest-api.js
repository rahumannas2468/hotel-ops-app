/* Real server adapter for the guest app. */
window.GuestAPI = (function(){
  async function call(method, path, body){
    let res;
    try{ res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit' }); }
    catch(e){ const err = new Error('offline'); err.status = 0; throw err; }
    let data = null; try{ data = await res.json(); }catch(e){}
    if(!res.ok){ const err = new Error((data && data.error) || 'error'); err.status = res.status; err.data = data; throw err; }
    return data;
  }
  return {
    session: (tok) => call('GET', '/api/guest/' + encodeURIComponent(tok) + '/session'),
    create: (tok, body) => call('POST', '/api/guest/' + encodeURIComponent(tok) + '/requests', body),
    track: (tok, list) => call('POST', '/api/guest/' + encodeURIComponent(tok) + '/track', { requests: list }),
    rate: (tok, body) => call('POST', '/api/guest/' + encodeURIComponent(tok) + '/rate', body)
  };
})();

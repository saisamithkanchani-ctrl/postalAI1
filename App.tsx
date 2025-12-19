
import React, { useState, useEffect } from 'react';
import { Layout } from './components/Layout';
import { Badge } from './components/Badge';
import { Login } from './components/Login';
import { UserDashboard } from './components/UserDashboard';
import { geminiService } from './services/geminiService';
import { emailService } from './services/emailService';
import { AnalysisResult, ComplaintRecord, UserSession } from './types';
import { Language, translations } from './translations';

const App: React.FC = () => {
  const [lang, setLang] = useState<Language>('en');
  const [session, setSession] = useState<UserSession | null>(null);
  
  const [isSyncing, setIsSyncing] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isUserSubmitting, setIsUserSubmitting] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editedDraft, setEditedDraft] = useState('');
  
  const [currentRecord, setCurrentRecord] = useState<ComplaintRecord | null>(null);
  const [history, setHistory] = useState<ComplaintRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'inbox' | 'sent'>('inbox');
  const [adminSource, setAdminSource] = useState<'portal' | 'gmail'>('portal');

  const t = translations[lang];

  useEffect(() => {
    const saved = localStorage.getItem('dak_seva_gmail_sync_v2');
    const savedLang = localStorage.getItem('dak_seva_lang') as Language;
    const savedSession = localStorage.getItem('dak_seva_session');
    
    if (savedLang) setLang(savedLang);
    if (savedSession) setSession(JSON.parse(savedSession));
    if (saved) {
      try {
        setHistory(JSON.parse(saved));
      } catch (e) {
        console.error("Failed to load history", e);
      }
    }
  }, []);

  useEffect(() => {
    localStorage.setItem('dak_seva_gmail_sync_v2', JSON.stringify(history));
    localStorage.setItem('dak_seva_lang', lang);
    if (session) localStorage.setItem('dak_seva_session', JSON.stringify(session));
    else localStorage.removeItem('dak_seva_session');
  }, [history, lang, session]);

  const handleSyncGmail = async () => {
    setIsSyncing(true);
    setError(null);
    try {
      const incoming = await emailService.fetchIncomingComplaints();
      const newMails = incoming.map(mail => ({...mail, source: 'gmail'})).filter(mail => !history.find(h => h.id === mail.id));
      if (newMails.length > 0) {
        setHistory(prev => [...newMails, ...prev]);
        setAdminSource('gmail');
        setActiveTab('inbox');
      }
    } catch (err) {
      setError("Failed to connect to Gmail servers.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSelectRecord = async (record: ComplaintRecord) => {
    setCurrentRecord(record);
    setIsEditing(false);
    if (record.status !== 'pending' && record.status !== 'auto_resolved') return;
    
    setIsAnalyzing(true);
    setError(null);
    try {
      const analysis = await geminiService.analyzeComplaint(record.originalText);
      const formalDraft = await geminiService.generateEmailResponse(
        record.originalText,
        analysis.category,
        analysis.sentiment,
        analysis.priority,
        lang
      );
      
      const updatedRecord: ComplaintRecord = {
        ...record,
        ...analysis,
        status: analysis.requiresReview ? 'drafted' : 'sent',
        formalEmailDraft: formalDraft,
        timestamp: analysis.requiresReview ? record.timestamp : Date.now()
      };

      if (!analysis.requiresReview && record.source === 'gmail') {
        await emailService.sendAutomatedResponse(
          record.customerEmail,
          `[Auto-Response] ${record.subject}`,
          formalDraft
        );
      }

      setCurrentRecord(updatedRecord);
      setHistory(prev => prev.map(r => r.id === record.id ? updatedRecord : r));
    } catch (err) {
      console.error(err);
      setError("Hybrid Analysis Engine failed to process this record.");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const startEditing = () => {
    if (currentRecord?.formalEmailDraft) {
      setEditedDraft(currentRecord.formalEmailDraft);
      setIsEditing(true);
    }
  };

  const saveEditedDraft = () => {
    if (currentRecord) {
      const updated = { ...currentRecord, formalEmailDraft: editedDraft };
      setCurrentRecord(updated);
      setHistory(prev => prev.map(r => r.id === currentRecord.id ? updated : r));
      setIsEditing(false);
    }
  };

  const handleDispatchResponse = async () => {
    if (!currentRecord || !currentRecord.formalEmailDraft) return;
    setIsSending(true);
    try {
      if (currentRecord.source === 'gmail') {
        await emailService.sendAutomatedResponse(
          currentRecord.customerEmail,
          currentRecord.subject,
          currentRecord.formalEmailDraft
        );
      }
      
      const updatedRecord: ComplaintRecord = {
        ...currentRecord,
        status: 'sent',
        timestamp: Date.now()
      };
      
      setCurrentRecord(updatedRecord);
      setHistory(prev => prev.map(r => r.id === currentRecord.id ? updatedRecord : r));
    } catch (err) {
      setError("Failed to dispatch response.");
    } finally {
      setIsSending(false);
    }
  };

  const handleUserAddComplaint = async (text: string, subject: string, type: 'Complaint' | 'Feedback', orderId?: string) => {
    if (!session) return;
    setIsUserSubmitting(true);
    setError(null);

    const tempId = crypto.randomUUID();
    const initialRecord: ComplaintRecord = {
      id: tempId,
      originalText: text,
      subject: subject,
      customerEmail: session.email,
      timestamp: Date.now(),
      status: 'pending',
      type: type,
      orderId: orderId,
      source: 'portal'
    };

    try {
      const analysis = await geminiService.analyzeComplaint(text);
      const instantAiResponse = await geminiService.generateEmailResponse(
        text,
        analysis.category,
        analysis.sentiment,
        analysis.priority,
        lang
      );

      const finalStatus: ComplaintRecord['status'] = analysis.requiresReview ? 'pending' : 'sent';

      const completedRecord: ComplaintRecord = {
        ...initialRecord,
        ...analysis,
        status: finalStatus,
        formalEmailDraft: instantAiResponse
      };

      setHistory(prev => [completedRecord, ...prev]);
    } catch (err) {
      console.error("Citizen Submission Analysis Failed:", err);
      setHistory(prev => [initialRecord, ...prev]);
    } finally {
      setIsUserSubmitting(false);
    }
  };

  const handleLogout = () => {
    setSession(null);
    setCurrentRecord(null);
    setIsEditing(false);
    localStorage.removeItem('dak_seva_session');
  };

  const adminFilteredHistory = history.filter(r => 
    r.source === adminSource && (activeTab === 'inbox' ? r.status !== 'sent' : r.status === 'sent')
  );

  return (
    <Layout lang={lang} onLanguageChange={setLang}>
      {session && (
        <div className="flex flex-col md:flex-row justify-between items-center mb-10 bg-white p-5 border-2 border-slate-100 rounded-sm shadow-sm gap-4">
           <div className="flex items-center gap-5">
              <div className="w-12 h-12 bg-india-post-red text-white flex items-center justify-center font-black text-xl rounded-sm shadow-inner">
                 {session.name[0]}
              </div>
              <div>
                 <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em]">{t.welcome}</p>
                 <h2 className="text-sm font-black text-slate-800 uppercase tracking-tight">
                   {session.name} • <span className="text-india-post-red">{session.role === 'admin' ? t.officialAccess : t.citizenAccess}</span>
                 </h2>
                 <p className="text-[10px] text-slate-400 font-bold">{session.email}</p>
              </div>
           </div>
           <button 
             onClick={handleLogout}
             className="px-6 py-2 bg-slate-50 border border-slate-200 text-[10px] font-black text-slate-500 uppercase tracking-widest hover:bg-red-50 hover:text-red-600 hover:border-red-100 transition-all rounded-sm"
           >
             {t.logout}
           </button>
        </div>
      )}

      {!session ? (
        <Login lang={lang} onLogin={setSession} />
      ) : session.role === 'user' ? (
        <UserDashboard 
          lang={lang} 
          session={session} 
          history={history} 
          onAddComplaint={handleUserAddComplaint}
          isSubmitting={isUserSubmitting}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 h-full min-h-[750px] animate-in slide-in-from-bottom-4 duration-700">
          
          <div className="lg:col-span-4 space-y-4">
            <div className="bg-white border-2 border-slate-100 rounded-sm overflow-hidden flex flex-col h-full shadow-sm">
              <div className="flex border-b border-slate-100 bg-slate-50">
                <button 
                  onClick={() => {setAdminSource('portal'); setCurrentRecord(null);}} 
                  className={`flex-1 py-4 text-[9px] font-black uppercase tracking-widest transition-all border-r border-slate-100 ${adminSource === 'portal' ? 'bg-india-post-red text-white' : 'text-slate-400 hover:text-slate-600'}`}
                >
                  {t.portalSource}
                </button>
                <button 
                  onClick={() => {setAdminSource('gmail'); setCurrentRecord(null);}} 
                  className={`flex-1 py-4 text-[9px] font-black uppercase tracking-widest transition-all ${adminSource === 'gmail' ? 'bg-india-post-red text-white' : 'text-slate-400 hover:text-slate-600'}`}
                >
                  {t.gmailSource}
                </button>
              </div>

              <div className="p-6 border-b border-slate-100 bg-white flex items-center justify-between">
                <div>
                   <h3 className="text-[10px] font-black uppercase text-slate-400">{adminSource === 'gmail' ? t.gmailInbox : 'Citizen Portal Feed'}</h3>
                   <span className="text-[9px] font-bold text-slate-800">{adminSource === 'gmail' ? 'official.support@indiapost.gov.in' : 'Active Submissions'}</span>
                </div>
                {adminSource === 'gmail' && (
                  <button 
                    onClick={handleSyncGmail} 
                    disabled={isSyncing} 
                    className={`p-2.5 rounded-sm transition-all shadow-sm ${isSyncing ? 'animate-spin bg-slate-100 text-slate-300' : 'bg-white text-india-post-red border border-slate-100 hover:bg-india-post-red hover:text-white'}`}
                  >
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" strokeWidth={2.5}/></svg>
                  </button>
                )}
              </div>
              
              <div className="flex border-b border-slate-100 bg-white">
                <button onClick={() => setActiveTab('inbox')} className={`flex-1 py-4 text-[10px] font-black uppercase tracking-widest border-b-2 transition-all flex items-center justify-center gap-3 ${activeTab === 'inbox' ? 'border-india-post-red text-india-post-red bg-red-50/20' : 'border-transparent text-slate-400'}`}>
                  {t.incoming}
                  <span className="bg-india-post-red text-white px-1.5 py-0.5 rounded text-[8px]">{history.filter(h => h.source === adminSource && (h.status === 'pending' || h.status === 'drafted')).length}</span>
                </button>
                <button onClick={() => setActiveTab('sent')} className={`flex-1 py-4 text-[10px] font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'sent' ? 'border-india-post-red text-india-post-red bg-red-50/20' : 'border-transparent text-slate-400'}`}>
                  {t.dispatched}
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4 max-h-[600px] bg-slate-50/40">
                {adminFilteredHistory.length === 0 ? (
                  <div className="text-center py-32 opacity-20 italic flex flex-col items-center gap-4">
                    <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" strokeWidth={1}/></svg>
                    <p className="text-[10px] font-black uppercase tracking-widest">{t.noActivity}</p>
                  </div>
                ) : (
                  adminFilteredHistory.map((item) => (
                    <div 
                      key={item.id} 
                      onClick={() => handleSelectRecord(item)} 
                      className={`p-5 rounded-sm border-2 cursor-pointer transition-all hover:translate-x-1 ${currentRecord?.id === item.id ? 'border-india-post-red bg-white shadow-xl' : 'border-slate-50 bg-white shadow-sm'}`}
                    >
                      <div className="flex justify-between items-start mb-2">
                        <span className="text-[9px] font-black text-slate-400 uppercase">{new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        {item.status === 'sent' ? (
                          <div className="text-[8px] font-black text-emerald-600 uppercase flex items-center gap-1">
                             <div className="w-1.5 h-1.5 bg-emerald-500 rounded-full"></div>
                             {t.resolved}
                          </div>
                        ) : item.status === 'drafted' ? (
                          <div className="text-[8px] font-black text-orange-500 uppercase flex items-center gap-1">
                             <div className="w-2 h-2 rounded-full bg-orange-400 shadow-sm animate-pulse"></div>
                             REVIEW
                          </div>
                        ) : null}
                      </div>
                      <h3 className="text-[11px] font-black text-slate-800 line-clamp-1 uppercase tracking-tight">{item.customerEmail}</h3>
                      <p className="text-[10px] text-slate-400 font-bold line-clamp-1 mt-1">{item.subject}</p>
                      <div className="flex gap-2 mt-2">
                         <span className={`text-[8px] font-black px-1.5 py-0.5 rounded-sm uppercase tracking-tighter ${item.type === 'Complaint' ? 'bg-red-50 text-india-post-red' : 'bg-slate-50 text-slate-600'}`}>
                            {item.type}
                         </span>
                         {item.requiresReview === false && (
                           <span className="bg-emerald-50 text-emerald-600 text-[8px] font-black px-1.5 py-0.5 rounded-sm uppercase tracking-tighter">
                             AUTO-HANDLED
                           </span>
                         )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="lg:col-span-8 space-y-6">
            {!currentRecord ? (
              <div className="h-full flex flex-col items-center justify-center bg-white border-2 border-slate-50 p-16 text-center rounded-sm">
                 <div className="w-24 h-24 bg-slate-50 rounded-full flex items-center justify-center mb-6">
                    <svg className="w-10 h-10 text-slate-200" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" strokeWidth={1.5}/></svg>
                 </div>
                 <h3 className="text-sm font-black text-slate-800 uppercase tracking-[0.3em]">{t.selectMessage}</h3>
                 <p className="text-xs text-slate-400 mt-3 max-w-xs mx-auto leading-relaxed">{t.selectPrompt}</p>
              </div>
            ) : (
              <div className="animate-in fade-in slide-in-from-right-8 duration-500 space-y-6">
                
                <div className="bg-white border-2 border-slate-100 rounded-sm p-8 shadow-sm">
                   <div className="flex flex-col md:flex-row justify-between md:items-start gap-6 pb-6 border-b border-slate-100">
                      <div className="flex-1">
                        <div className="flex items-center gap-3 mb-2">
                           <span className={`text-[9px] font-black px-2 py-1 rounded-sm uppercase tracking-widest ${currentRecord.source === 'gmail' ? 'bg-orange-100 text-orange-700' : 'bg-blue-100 text-blue-700'}`}>
                              {currentRecord.source === 'gmail' ? 'Gmail Inbound' : 'Portal Submission'}
                           </span>
                           {currentRecord.confidenceScore !== undefined && (
                             <Badge label={t.confidence} type="confidence" value={currentRecord.confidenceScore.toFixed(2)} />
                           )}
                        </div>
                        <h2 className="text-2xl font-black text-slate-800 tracking-tighter uppercase leading-tight">{currentRecord.subject}</h2>
                        <span className="text-xs font-bold text-india-post-red border-b border-india-post-red/20">{currentRecord.customerEmail}</span>
                      </div>
                      <div className="flex flex-wrap gap-3">
                         <Badge label={t.category} type="category" value={currentRecord.category || t.pending} />
                         <Badge label={t.priority} type="priority" value={currentRecord.priority || t.pending} />
                         {currentRecord.requiresReview !== undefined && (
                           <Badge 
                             label="Workflow" 
                             type="status" 
                             value={currentRecord.requiresReview ? t.requiresReview : t.autoApproved} 
                           />
                         )}
                      </div>
                   </div>
                   <div className="pt-8">
                      <h4 className="text-[10px] font-black text-slate-300 uppercase tracking-[0.4em] mb-4">{t.grievanceContent}</h4>
                      <div className="p-8 bg-slate-50/50 border-2 border-slate-100 text-slate-600 italic text-sm font-medium leading-[1.8] rounded-sm relative">
                         {currentRecord.originalText}
                         {currentRecord.orderId && (
                            <div className="mt-4 pt-4 border-t border-slate-100 flex items-center gap-2">
                               <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Linked Order:</span>
                               <span className="text-[10px] font-black text-india-post-red">{currentRecord.orderId}</span>
                            </div>
                         )}
                      </div>
                   </div>
                </div>

                <div className="bg-white border-2 border-slate-100 rounded-sm shadow-2xl overflow-hidden relative">
                  {isAnalyzing && (
                    <div className="absolute inset-0 bg-white/90 backdrop-blur-sm z-30 flex flex-col items-center justify-center">
                       <div className="w-12 h-12 border-4 border-india-post-red/20 border-t-india-post-red rounded-full animate-spin mb-4"></div>
                       <p className="text-[10px] font-black text-india-post-red uppercase tracking-widest">{t.aiProcessing}</p>
                    </div>
                  )}
                  
                  <div className="px-8 py-6 border-b border-slate-100 flex flex-col md:flex-row items-center justify-between bg-white gap-4">
                    <div className="flex-1">
                      <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em]">{t.responseDraft}</h3>
                      <p className="text-xs font-bold text-slate-800">
                        {currentRecord.requiresReview === false ? t.fastTrack : t.reviewPrompt}
                      </p>
                    </div>
                    
                    <div className="flex items-center gap-4">
                      {currentRecord.status !== 'sent' && !isEditing && (
                        <button 
                          onClick={startEditing}
                          className="px-6 py-4 bg-slate-50 border border-slate-200 text-slate-600 text-[10px] font-black uppercase tracking-[0.2em] rounded-sm hover:bg-[#003366] hover:text-white hover:border-[#003366] transition-all"
                        >
                          {t.editResponse}
                        </button>
                      )}

                      {currentRecord.status === 'sent' ? (
                        <div className="px-8 py-4 bg-emerald-600 text-white rounded-sm text-[10px] font-black uppercase tracking-[0.2em] shadow-lg flex items-center gap-2">
                           <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"/></svg>
                           {t.dispatchedSuccess}
                        </div>
                      ) : isEditing ? (
                        <div className="flex items-center gap-3">
                           <button 
                             onClick={() => setIsEditing(false)}
                             className="px-6 py-4 text-slate-400 text-[10px] font-black uppercase tracking-[0.2em] hover:text-slate-600"
                           >
                             {t.cancel}
                           </button>
                           <button 
                             onClick={saveEditedDraft}
                             className="px-8 py-4 bg-[#003366] text-white text-[10px] font-black uppercase tracking-[0.2em] rounded-sm shadow-xl"
                           >
                             {t.saveChanges}
                           </button>
                        </div>
                      ) : (
                        <button 
                          onClick={handleDispatchResponse} 
                          disabled={isSending || !currentRecord.formalEmailDraft} 
                          className={`px-12 py-4 rounded-sm font-black text-[10px] uppercase tracking-[0.2em] shadow-2xl transition-all active:scale-95 flex items-center gap-3 ${isSending || !currentRecord.formalEmailDraft ? 'bg-slate-100 text-slate-300' : 'bg-india-post-red text-white hover:bg-red-700'}`}
                        >
                          {isSending ? (
                             <>
                               <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                               {t.transmitting}
                             </>
                          ) : (
                             <>
                               <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path d="M10.894 2.553a1 1 0 00-1.788 0l-7 14a1 1 0 001.169 1.409l5-1.429A1 1 0 009 15.571V11a1 1 0 112 0v4.571a1 1 0 00.725.962l5 1.428a1 1 0 001.17-1.408l-7-14z"/></svg>
                               {t.transmit}
                             </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                  
                  <div className="bg-white leading-[2.2] font-serif text-slate-800 text-lg min-h-[500px] border-b-[16px] border-india-post-red shadow-inner relative group">
                    <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 opacity-[0.03] pointer-events-none select-none">
                       <svg className="w-80 h-80 text-india-post-red" fill="currentColor" viewBox="0 0 24 24"><path d="M21,4H3C1.9,4,1,4.9,1,6v12c0,1.1,0.9,2,2,2h18c1.1,0,2-0.9,2-2V6C23,4.9,22.1,4,21,4z M21,18H3V8l9,5l9-5V18z M12,11L3,6h18L12,11z" /></svg>
                    </div>

                    {isEditing ? (
                      <textarea
                        value={editedDraft}
                        onChange={(e) => setEditedDraft(e.target.value)}
                        className="w-full h-[500px] p-16 outline-none bg-yellow-50/30 font-serif leading-[2.2] resize-none border-0 block relative z-10"
                        placeholder="Draft response..."
                      />
                    ) : (
                      <div className="p-16 whitespace-pre-wrap relative z-10">
                        {currentRecord.formalEmailDraft || (isAnalyzing ? 'Initializing Hybrid Processing Engine...' : 'Select a message to begin drafting.')}
                      </div>
                    )}
                  </div>
                </div>
                {error && <div className="p-5 bg-red-50 text-india-post-red text-[10px] font-black uppercase tracking-widest border border-red-100">{error}</div>}
              </div>
            )}
          </div>
        </div>
      )}
    </Layout>
  );
};

export default App;

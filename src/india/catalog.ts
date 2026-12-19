import { ConstituentDefinition, IndianIndexDefinition } from './types';

export const CORE_OVERVIEW_INDEX_IDS = [
  'NIFTY50',
  'SENSEX',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYSMALLCAP100',
  'NIFTYNEXT50',
  'INDIAVIX'
] as const;

export const INITIAL_INDIAN_INDEX_CATALOG: IndianIndexDefinition[] = [
  // A. Broad Market Indices (NSE)
  { id: 'NIFTY50', name: 'NIFTY 50', nseName: 'NIFTY 50', exchange: 'NSE', category: 'BROAD', yahooTicker: '^NSEI', tvSymbol: 'NSE:NIFTY', isCore: true, active: true },
  { id: 'NIFTYNEXT50', name: 'NIFTY NEXT 50', nseName: 'NIFTY NEXT 50', exchange: 'NSE', category: 'BROAD', yahooTicker: '^NSMIDCP', tvSymbol: 'NSE:NIFTYJR', isCore: true, active: true },
  { id: 'NIFTY100', name: 'NIFTY 100', nseName: 'NIFTY 100', exchange: 'NSE', category: 'BROAD', yahooTicker: '^CNX100', tvSymbol: 'NSE:CNX100', active: true },
  { id: 'NIFTY200', name: 'NIFTY 200', nseName: 'NIFTY 200', exchange: 'NSE', category: 'BROAD', yahooTicker: '^CNX200', tvSymbol: 'NSE:CNX200', active: true },
  { id: 'NIFTY500', name: 'NIFTY 500', nseName: 'NIFTY 500', exchange: 'NSE', category: 'BROAD', yahooTicker: '^CNX500', tvSymbol: 'NSE:CNX500', active: true },
  { id: 'MIDCPNIFTY', name: 'NIFTY MIDCAP SELECT', nseName: 'NIFTY MIDCAP SELECT', exchange: 'NSE', category: 'BROAD', yahooTicker: '^NSEMDCP50', tvSymbol: 'NSE:MIDCPNIFTY', isCore: true, active: true },
  { id: 'NIFTYMIDCAP50', name: 'NIFTY MIDCAP 50', nseName: 'NIFTY MIDCAP 50', exchange: 'NSE', category: 'BROAD', yahooTicker: '^NSEMDCP50', tvSymbol: 'NSE:NIFTYMIDCAP50', active: true },
  { id: 'NIFTYMIDCAP100', name: 'NIFTY MIDCAP 100', nseName: 'NIFTY MIDCAP 100', exchange: 'NSE', category: 'BROAD', yahooTicker: '^CNXM100', tvSymbol: 'NSE:CNXMIDCAP', active: true },
  { id: 'NIFTYMIDCAP150', name: 'NIFTY MIDCAP 150', nseName: 'NIFTY MIDCAP 150', exchange: 'NSE', category: 'BROAD', yahooTicker: 'NIFTY_MIDCAP_150.NS', tvSymbol: 'NSE:NIFTYMIDCAP150', active: true },
  { id: 'NIFTYSMALLCAP50', name: 'NIFTY SMALLCAP 50', nseName: 'NIFTY SMALLCAP 50', exchange: 'NSE', category: 'BROAD', yahooTicker: '^CNXSC', tvSymbol: 'NSE:NIFTYSMALLCAP50', active: true },
  { id: 'NIFTYSMALLCAP100', name: 'NIFTY SMALLCAP 100', nseName: 'NIFTY SMALLCAP 100', exchange: 'NSE', category: 'BROAD', yahooTicker: '^CNXSC', tvSymbol: 'NSE:CNXSMALLCAP', isCore: true, active: true },
  { id: 'NIFTYSMALLCAP250', name: 'NIFTY SMALLCAP 250', nseName: 'NIFTY SMALLCAP 250', exchange: 'NSE', category: 'BROAD', yahooTicker: 'NIFTY_SMLCAP_250.NS', tvSymbol: 'NSE:NIFTYSMLCAP250', active: true },

  // Volatility
  { id: 'INDIAVIX', name: 'INDIA VIX', nseName: 'INDIA VIX', exchange: 'NSE', category: 'VOLATILITY', yahooTicker: '^INDIAVIX', tvSymbol: 'NSE:INDIAVIX', isCore: true, active: true },

  // B. Sectoral Indices (NSE)
  { id: 'BANKNIFTY', name: 'NIFTY BANK', nseName: 'NIFTY BANK', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^NSEBANK', tvSymbol: 'NSE:BANKNIFTY', sectorKey: 'Banking', isCore: true, active: true },
  { id: 'FINNIFTY', name: 'NIFTY FINANCIAL SERVICES', nseName: 'NIFTY FINANCIAL SERVICES', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_FIN_SERVICE.NS', tvSymbol: 'NSE:CNXFINANCE', sectorKey: 'Financial Services', isCore: true, active: true },
  { id: 'NIFTYFINEXBANK', name: 'NIFTY FINANCIAL SERVICES EX-BANK', nseName: 'NIFTY FINANCIAL SERVICES EX-BANK', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_FIN_SRV_EX_BNK.NS', tvSymbol: 'NSE:NIFTYFINEXBANK', sectorKey: 'NBFC & Insurance', active: true },
  { id: 'NIFTYPVTBANK', name: 'NIFTY PRIVATE BANK', nseName: 'NIFTY PRIVATE BANK', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_PVT_BANK.NS', tvSymbol: 'NSE:NIFTYPVTBANK', sectorKey: 'Private Banks', active: true },
  { id: 'NIFTYPSUBANK', name: 'NIFTY PSU BANK', nseName: 'NIFTY PSU BANK', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXPSUBANK', tvSymbol: 'NSE:CNXPSUBANK', sectorKey: 'PSU Banks', active: true },
  { id: 'NIFTYIT', name: 'NIFTY IT', nseName: 'NIFTY IT', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXIT', tvSymbol: 'NSE:CNXIT', sectorKey: 'IT', active: true },
  { id: 'NIFTYAUTO', name: 'NIFTY AUTO', nseName: 'NIFTY AUTO', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXAUTO', tvSymbol: 'NSE:CNXAUTO', sectorKey: 'Auto', active: true },
  { id: 'NIFTYFMCG', name: 'NIFTY FMCG', nseName: 'NIFTY FMCG', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXFMCG', tvSymbol: 'NSE:CNXFMCG', sectorKey: 'FMCG', active: true },
  { id: 'NIFTYPHARMA', name: 'NIFTY PHARMA', nseName: 'NIFTY PHARMA', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXPHARMA', tvSymbol: 'NSE:CNXPHARMA', sectorKey: 'Pharma', active: true },
  { id: 'NIFTYHEALTHCARE', name: 'NIFTY HEALTHCARE INDEX', nseName: 'NIFTY HEALTHCARE INDEX', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_HEALTHCARE.NS', tvSymbol: 'NSE:NIFTYHEALTHCARE', sectorKey: 'Healthcare', active: true },
  { id: 'NIFTYMETAL', name: 'NIFTY METAL', nseName: 'NIFTY METAL', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXMETAL', tvSymbol: 'NSE:CNXMETAL', sectorKey: 'Metal', active: true },
  { id: 'NIFTYREALTY', name: 'NIFTY REALTY', nseName: 'NIFTY REALTY', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXREALTY', tvSymbol: 'NSE:CNXREALTY', sectorKey: 'Realty', active: true },
  { id: 'NIFTYMEDIA', name: 'NIFTY MEDIA', nseName: 'NIFTY MEDIA', exchange: 'NSE', category: 'SECTORAL', yahooTicker: '^CNXMEDIA', tvSymbol: 'NSE:CNXMEDIA', sectorKey: 'Media', active: true },
  { id: 'NIFTYOILGAS', name: 'NIFTY OIL & GAS', nseName: 'NIFTY OIL & GAS', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_OIL_AND_GAS.NS', tvSymbol: 'NSE:NIFTYOILGAS', sectorKey: 'Oil & Gas', active: true },
  { id: 'NIFTYCONSDUR', name: 'NIFTY CONSUMER DURABLES', nseName: 'NIFTY CONSUMER DURABLES', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_CONSR_DURBL.NS', tvSymbol: 'NSE:NIFTYCONSDUR', sectorKey: 'Consumer Durables', active: true },
  { id: 'NIFTYTELECOM', name: 'NIFTY TELECOM', nseName: 'NIFTY TELECOM', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'BHARTIARTL.NS', tvSymbol: 'NSE:NIFTYTELECOM', sectorKey: 'Telecom', active: true },
  { id: 'NIFTYCAPMKT', name: 'NIFTY CAPITAL MARKETS', nseName: 'NIFTY CAPITAL MARKETS', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_CAPITAL_MKTS.NS', tvSymbol: 'NSE:NIFTYCAPMKT', sectorKey: 'Capital Markets', active: true },
  { id: 'NIFTYCHEMICALS', name: 'NIFTY CHEMICALS', nseName: 'NIFTY CHEMICALS', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NIFTY_CHEMICALS.NS', tvSymbol: 'NSE:NIFTYCHEMICALS', sectorKey: 'Chemicals', active: true },
  { id: 'NIFTYCEMENT', name: 'NIFTY CEMENT', nseName: 'NIFTY CEMENT', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'ULTRACEMCO.NS', tvSymbol: 'NSE:ULTRACEMCO', sectorKey: 'Cement', active: true },
  { id: 'NIFTYPOWER', name: 'NIFTY POWER', nseName: 'NIFTY POWER', exchange: 'NSE', category: 'SECTORAL', yahooTicker: 'NTPC.NS', tvSymbol: 'NSE:NTPC', sectorKey: 'Power', active: true },

  // C. Thematic Indices (NSE)
  { id: 'NIFTYDEFENCE', name: 'NIFTY INDIA DEFENCE', nseName: 'NIFTY INDIA DEFENCE', exchange: 'NSE', category: 'THEMATIC', yahooTicker: 'NIFTY_IND_DEFENCE.NS', tvSymbol: 'NSE:NIFTYDEFENCE', active: true },
  { id: 'NIFTYDIGITAL', name: 'NIFTY INDIA DIGITAL', nseName: 'NIFTY INDIA DIGITAL', exchange: 'NSE', category: 'THEMATIC', yahooTicker: 'NIFTY_IND_DIGITAL.NS', tvSymbol: 'NSE:NIFTYDIGITAL', active: true },
  { id: 'NIFTYEV', name: 'NIFTY EV & NEW AGE AUTOMOTIVE', nseName: 'NIFTY EV & NEW AGE AUTOMOTIVE', exchange: 'NSE', category: 'THEMATIC', yahooTicker: 'NIFTY_EV_NEW_AGE.NS', tvSymbol: 'NSE:NIFTYEV', active: true },
  { id: 'NIFTYMFG', name: 'NIFTY INDIA MANUFACTURING', nseName: 'NIFTY INDIA MANUFACTURING', exchange: 'NSE', category: 'THEMATIC', yahooTicker: 'NIFTY_INDIA_MFG.NS', tvSymbol: 'NSE:NIFTYMFG', active: true },
  { id: 'NIFTYRAILWAYS', name: 'NIFTY INDIA RAILWAYS PSU', nseName: 'NIFTY INDIA RAILWAYS PSU', exchange: 'NSE', category: 'THEMATIC', yahooTicker: 'IRCTC.NS', tvSymbol: 'NSE:IRCTC', active: true },
  { id: 'NIFTYINFRA', name: 'NIFTY INFRASTRUCTURE', nseName: 'NIFTY INFRASTRUCTURE', exchange: 'NSE', category: 'THEMATIC', yahooTicker: '^CNXINFRA', tvSymbol: 'NSE:CNXINFRA', sectorKey: 'Infrastructure', active: true },
  { id: 'NIFTYENERGY', name: 'NIFTY ENERGY', nseName: 'NIFTY ENERGY', exchange: 'NSE', category: 'THEMATIC', yahooTicker: '^CNXENERGY', tvSymbol: 'NSE:CNXENERGY', sectorKey: 'Energy', active: true },
  { id: 'NIFTYCOMMODITIES', name: 'NIFTY COMMODITIES', nseName: 'NIFTY COMMODITIES', exchange: 'NSE', category: 'THEMATIC', yahooTicker: '^CNXCMDT', tvSymbol: 'NSE:CNXCOMMODITIES', active: true },
  { id: 'NIFTYSERVICES', name: 'NIFTY SERVICES SECTOR', nseName: 'NIFTY SERVICES SECTOR', exchange: 'NSE', category: 'THEMATIC', yahooTicker: '^CNXSERVICE', tvSymbol: 'NSE:CNXSERVICE', active: true },
  { id: 'NIFTYTOURISM', name: 'NIFTY INDIA TOURISM', nseName: 'NIFTY INDIA TOURISM', exchange: 'NSE', category: 'THEMATIC', yahooTicker: 'NIFTY_IND_TOURISM.NS', tvSymbol: 'NSE:NIFTYTOURISM', active: true },

  // D. BSE Indices
  { id: 'SENSEX', name: 'BSE SENSEX', nseName: 'SENSEX', exchange: 'BSE', category: 'BSE', yahooTicker: '^BSESN', tvSymbol: 'BSE:SENSEX', isCore: true, active: true },
  { id: 'BANKEX', name: 'BSE BANKEX', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-BANK.BO', tvSymbol: 'BSE:BANKEX', sectorKey: 'Banking', active: true },
  { id: 'BSE100', name: 'BSE 100', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-100.BO', tvSymbol: 'BSE:BSE100', active: true },
  { id: 'BSE200', name: 'BSE 200', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-200.BO', tvSymbol: 'BSE:BSE200', active: true },
  { id: 'BSE500', name: 'BSE 500', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-500.BO', tvSymbol: 'BSE:BSE500', active: true },
  { id: 'BSEMIDCAP', name: 'BSE MIDCAP', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-MIDCAP.BO', tvSymbol: 'BSE:BSEMIDCAP', active: true },
  { id: 'BSESMALLCAP', name: 'BSE SMALLCAP', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-SMLCAP.BO', tvSymbol: 'BSE:BSESMALLCAP', active: true },
  { id: 'BSEAUTO', name: 'BSE AUTO', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-AUTO.BO', tvSymbol: 'BSE:AUTO', active: true },
  { id: 'BSEIT', name: 'BSE IT', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-IT.BO', tvSymbol: 'BSE:IT', active: true },
  { id: 'BSEHEALTHCARE', name: 'BSE HEALTHCARE', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-HC.BO', tvSymbol: 'BSE:HC', active: true },
  { id: 'BSEMETAL', name: 'BSE METAL', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-METAL.BO', tvSymbol: 'BSE:METAL', active: true },
  { id: 'BSEPOWER', name: 'BSE POWER', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-POWER.BO', tvSymbol: 'BSE:POWER', active: true },
  { id: 'BSEREALTY', name: 'BSE REALTY', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-REALTY.BO', tvSymbol: 'BSE:REALTY', active: true },
  { id: 'BSEFMCG', name: 'BSE FMCG', exchange: 'BSE', category: 'BSE', yahooTicker: 'BSE-FMCG.BO', tvSymbol: 'BSE:FMCG', active: true }
];

// All 50 NIFTY 50 Constituents + Key Banking / Financial Constituents
export const INDIAN_CONSTITUENTS_CATALOG: ConstituentDefinition[] = [
  // Financial Services & Banking
  { symbol: 'HDFCBANK', nseTicker: 'HDFCBANK.NS', bseTicker: 'HDFCBANK.BO', name: 'HDFC Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 11.45, bankNiftyWeight: 28.4, finniftyWeight: 32.1, sensexWeight: 13.2, isPrivateBank: true },
  { symbol: 'ICICIBANK', nseTicker: 'ICICIBANK.NS', bseTicker: 'ICICIBANK.BO', name: 'ICICI Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 8.12, bankNiftyWeight: 23.6, finniftyWeight: 22.8, sensexWeight: 9.4, isPrivateBank: true },
  { symbol: 'SBIN', nseTicker: 'SBIN.NS', bseTicker: 'SBIN.BO', name: 'State Bank of India', sector: 'Banking', industry: 'Public Sector Bank', niftyWeight: 3.15, bankNiftyWeight: 10.8, finniftyWeight: 8.9, sensexWeight: 3.6, isPsuBank: true },
  { symbol: 'AXISBANK', nseTicker: 'AXISBANK.NS', bseTicker: 'AXISBANK.BO', name: 'Axis Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 3.05, bankNiftyWeight: 9.6, finniftyWeight: 8.2, sensexWeight: 3.5, isPrivateBank: true },
  { symbol: 'KOTAKBANK', nseTicker: 'KOTAKBANK.NS', bseTicker: 'KOTAKBANK.BO', name: 'Kotak Mahindra Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 2.55, bankNiftyWeight: 9.2, finniftyWeight: 7.4, sensexWeight: 2.9, isPrivateBank: true },
  { symbol: 'INDUSINDBK', nseTicker: 'INDUSINDBK.NS', bseTicker: 'INDUSINDBK.BO', name: 'IndusInd Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 0.72, bankNiftyWeight: 4.5, sensexWeight: 0.85, isPrivateBank: true },
  { symbol: 'BAJFINANCE', nseTicker: 'BAJFINANCE.NS', bseTicker: 'BAJFINANCE.BO', name: 'Bajaj Finance Ltd', sector: 'Financial Services', industry: 'NBFC', niftyWeight: 1.98, finniftyWeight: 6.8, sensexWeight: 2.3 },
  { symbol: 'BAJAJFINSV', nseTicker: 'BAJAJFINSV.NS', bseTicker: 'BAJAJFINSV.BO', name: 'Bajaj Finserv Ltd', sector: 'Financial Services', industry: 'Financial Services', niftyWeight: 0.92, finniftyWeight: 3.1, sensexWeight: 1.05 },
  { symbol: 'JIOFIN', nseTicker: 'JIOFIN.NS', bseTicker: 'JIOFIN.BO', name: 'Jio Financial Services Ltd', sector: 'Financial Services', industry: 'NBFC', niftyWeight: 0.85, finniftyWeight: 2.4 },
  { symbol: 'HDFCLIFE', nseTicker: 'HDFCLIFE.NS', bseTicker: 'HDFCLIFE.BO', name: 'HDFC Life Insurance Co Ltd', sector: 'Financial Services', industry: 'Life Insurance', niftyWeight: 0.68, finniftyWeight: 2.1 },
  { symbol: 'SBILIFE', nseTicker: 'SBILIFE.NS', bseTicker: 'SBILIFE.BO', name: 'SBI Life Insurance Co Ltd', sector: 'Financial Services', industry: 'Life Insurance', niftyWeight: 0.65, finniftyWeight: 1.9 },
  { symbol: 'SHRIRAMFIN', nseTicker: 'SHRIRAMFIN.NS', bseTicker: 'SHRIRAMFIN.BO', name: 'Shriram Finance Ltd', sector: 'Financial Services', industry: 'NBFC', niftyWeight: 0.78, finniftyWeight: 2.2 },

  // Energy & Oil & Gas
  { symbol: 'RELIANCE', nseTicker: 'RELIANCE.NS', bseTicker: 'RELIANCE.BO', name: 'Reliance Industries Ltd', sector: 'Oil & Gas', industry: 'Refineries & Petrochemicals', niftyWeight: 8.85, sensexWeight: 10.3 },
  { symbol: 'ONGC', nseTicker: 'ONGC.NS', bseTicker: 'ONGC.BO', name: 'Oil & Natural Gas Corp Ltd', sector: 'Oil & Gas', industry: 'Exploration & Production', niftyWeight: 0.92 },
  { symbol: 'NTPC', nseTicker: 'NTPC.NS', bseTicker: 'NTPC.BO', name: 'NTPC Ltd', sector: 'Power', industry: 'Power Generation', niftyWeight: 1.55, sensexWeight: 1.8 },
  { symbol: 'POWERGRID', nseTicker: 'POWERGRID.NS', bseTicker: 'POWERGRID.BO', name: 'Power Grid Corp of India Ltd', sector: 'Power', industry: 'Power Transmission', niftyWeight: 1.28, sensexWeight: 1.5 },
  { symbol: 'COALINDIA', nseTicker: 'COALINDIA.NS', bseTicker: 'COALINDIA.BO', name: 'Coal India Ltd', sector: 'Energy', industry: 'Coal Mining', niftyWeight: 0.95 },

  // Information Technology
  { symbol: 'INFY', nseTicker: 'INFY.NS', bseTicker: 'INFY.BO', name: 'Infosys Ltd', sector: 'IT', industry: 'IT Services', niftyWeight: 5.95, sensexWeight: 6.9 },
  { symbol: 'TCS', nseTicker: 'TCS.NS', bseTicker: 'TCS.BO', name: 'Tata Consultancy Services Ltd', sector: 'IT', industry: 'IT Services', niftyWeight: 4.15, sensexWeight: 4.8 },
  { symbol: 'HCLTECH', nseTicker: 'HCLTECH.NS', bseTicker: 'HCLTECH.BO', name: 'HCL Technologies Ltd', sector: 'IT', industry: 'IT Services', niftyWeight: 1.72, sensexWeight: 2.0 },
  { symbol: 'TECHM', nseTicker: 'TECHM.NS', bseTicker: 'TECHM.BO', name: 'Tech Mahindra Ltd', sector: 'IT', industry: 'IT Services', niftyWeight: 0.95, sensexWeight: 1.1 },
  { symbol: 'WIPRO', nseTicker: 'WIPRO.NS', bseTicker: 'WIPRO.BO', name: 'Wipro Ltd', sector: 'IT', industry: 'IT Services', niftyWeight: 0.72 },

  // Telecom & Consumer / Tech
  { symbol: 'BHARTIARTL', nseTicker: 'BHARTIARTL.NS', bseTicker: 'BHARTIARTL.BO', name: 'Bharti Airtel Ltd', sector: 'Telecom', industry: 'Telecom Services', niftyWeight: 3.95, sensexWeight: 4.6 },
  { symbol: 'TRENT', nseTicker: 'TRENT.NS', bseTicker: 'TRENT.BO', name: 'Trent Ltd', sector: 'Consumer Services', industry: 'Retail', niftyWeight: 1.45 },
  { symbol: 'TITAN', nseTicker: 'TITAN.NS', bseTicker: 'TITAN.BO', name: 'Titan Company Ltd', sector: 'Consumer Durables', industry: 'Gems & Jewellery', niftyWeight: 1.38, sensexWeight: 1.6 },
  { symbol: 'ETERNAL', nseTicker: 'ETERNAL.NS', bseTicker: 'ETERNAL.BO', name: 'Eternal Ltd (Zomato)', sector: 'Consumer Services', industry: 'E-Commerce', niftyWeight: 1.15, sensexWeight: 1.3 },

  // Infrastructure, Capital Goods & Defence
  { symbol: 'LT', nseTicker: 'LT.NS', bseTicker: 'LT.BO', name: 'Larsen & Toubro Ltd', sector: 'Infrastructure', industry: 'Engineering & Construction', niftyWeight: 4.12, sensexWeight: 4.8 },
  { symbol: 'BEL', nseTicker: 'BEL.NS', bseTicker: 'BEL.BO', name: 'Bharat Electronics Ltd', sector: 'Defence', industry: 'Aerospace & Defence', niftyWeight: 1.05 },
  { symbol: 'ADANIPORTS', nseTicker: 'ADANIPORTS.NS', bseTicker: 'ADANIPORTS.BO', name: 'Adani Ports & SEZ Ltd', sector: 'Infrastructure', industry: 'Ports & Logistics', niftyWeight: 0.92, sensexWeight: 1.05 },
  { symbol: 'ADANIENT', nseTicker: 'ADANIENT.NS', bseTicker: 'ADANIENT.BO', name: 'Adani Enterprises Ltd', sector: 'Metals & Diversified', industry: 'Trading & Infra', niftyWeight: 0.75 },

  // Automobiles
  { symbol: 'M&M', nseTicker: 'M&M.NS', bseTicker: 'M&M.BO', name: 'Mahindra & Mahindra Ltd', sector: 'Auto', industry: 'Automobiles', niftyWeight: 2.38, sensexWeight: 2.7 },
  { symbol: 'MARUTI', nseTicker: 'MARUTI.NS', bseTicker: 'MARUTI.BO', name: 'Maruti Suzuki India Ltd', sector: 'Auto', industry: 'Passenger Vehicles', niftyWeight: 1.48, sensexWeight: 1.7 },
  { symbol: 'TATAMOTORS', nseTicker: 'TATAMOTORS.NS', bseTicker: 'TATAMOTORS.BO', name: 'Tata Motors Ltd', sector: 'Auto', industry: 'Automobiles', niftyWeight: 1.35, sensexWeight: 1.55 },
  { symbol: 'BAJAJ-AUTO', nseTicker: 'BAJAJ-AUTO.NS', bseTicker: 'BAJAJ-AUTO.BO', name: 'Bajaj Auto Ltd', sector: 'Auto', industry: '2/3 Wheelers', niftyWeight: 0.98 },
  { symbol: 'EICHERMOT', nseTicker: 'EICHERMOT.NS', bseTicker: 'EICHERMOT.BO', name: 'Eicher Motors Ltd', sector: 'Auto', industry: '2 Wheelers & CVs', niftyWeight: 0.65 },
  { symbol: 'HEROMOTOCO', nseTicker: 'HEROMOTOCO.NS', bseTicker: 'HEROMOTOCO.BO', name: 'Hero MotoCorp Ltd', sector: 'Auto', industry: '2 Wheelers', niftyWeight: 0.55 },

  // FMCG
  { symbol: 'ITC', nseTicker: 'ITC.NS', bseTicker: 'ITC.BO', name: 'ITC Ltd', sector: 'FMCG', industry: 'Diversified FMCG', niftyWeight: 4.18, sensexWeight: 4.85 },
  { symbol: 'HINDUNILVR', nseTicker: 'HINDUNILVR.NS', bseTicker: 'HINDUNILVR.BO', name: 'Hindustan Unilever Ltd', sector: 'FMCG', industry: 'Personal Care', niftyWeight: 2.08, sensexWeight: 2.4 },
  { symbol: 'NESTLEIND', nseTicker: 'NESTLEIND.NS', bseTicker: 'NESTLEIND.BO', name: 'Nestle India Ltd', sector: 'FMCG', industry: 'Packaged Foods', niftyWeight: 0.85, sensexWeight: 1.0 },
  { symbol: 'TATACONSUM', nseTicker: 'TATACONSUM.NS', bseTicker: 'TATACONSUM.BO', name: 'Tata Consumer Products Ltd', sector: 'FMCG', industry: 'Tea & Foods', niftyWeight: 0.65 },

  // Pharma & Healthcare
  { symbol: 'SUNPHARMA', nseTicker: 'SUNPHARMA.NS', bseTicker: 'SUNPHARMA.BO', name: 'Sun Pharmaceutical Industries Ltd', sector: 'Pharma', industry: 'Pharmaceuticals', niftyWeight: 1.82, sensexWeight: 2.1 },
  { symbol: 'CIPLA', nseTicker: 'CIPLA.NS', bseTicker: 'CIPLA.BO', name: 'Cipla Ltd', sector: 'Pharma', industry: 'Pharmaceuticals', niftyWeight: 0.78 },
  { symbol: 'DRREDDY', nseTicker: 'DRREDDY.NS', bseTicker: 'DRREDDY.BO', name: 'Dr Reddys Laboratories Ltd', sector: 'Pharma', industry: 'Pharmaceuticals', niftyWeight: 0.72 },
  { symbol: 'APOLLOHOSP', nseTicker: 'APOLLOHOSP.NS', bseTicker: 'APOLLOHOSP.BO', name: 'Apollo Hospitals Enterprise Ltd', sector: 'Healthcare', industry: 'Hospitals', niftyWeight: 0.64 },

  // Metals & Cement & Materials
  { symbol: 'TATASTEEL', nseTicker: 'TATASTEEL.NS', bseTicker: 'TATASTEEL.BO', name: 'Tata Steel Ltd', sector: 'Metal', industry: 'Steel', niftyWeight: 1.15, sensexWeight: 1.35 },
  { symbol: 'JSWSTEEL', nseTicker: 'JSWSTEEL.NS', bseTicker: 'JSWSTEEL.BO', name: 'JSW Steel Ltd', sector: 'Metal', industry: 'Steel', niftyWeight: 0.85 },
  { symbol: 'HINDALCO', nseTicker: 'HINDALCO.NS', bseTicker: 'HINDALCO.BO', name: 'Hindalco Industries Ltd', sector: 'Metal', industry: 'Aluminium & Copper', niftyWeight: 0.92 },
  { symbol: 'ULTRACEMCO', nseTicker: 'ULTRACEMCO.NS', bseTicker: 'ULTRACEMCO.BO', name: 'UltraTech Cement Ltd', sector: 'Cement', industry: 'Cement', niftyWeight: 1.18, sensexWeight: 1.35 },
  { symbol: 'GRASIM', nseTicker: 'GRASIM.NS', bseTicker: 'GRASIM.BO', name: 'Grasim Industries Ltd', sector: 'Cement', industry: 'Diversified Materials', niftyWeight: 0.86 },
  { symbol: 'ASIANPAINT', nseTicker: 'ASIANPAINT.NS', bseTicker: 'ASIANPAINT.BO', name: 'Asian Paints Ltd', sector: 'Consumer Durables', industry: 'Paints', niftyWeight: 1.12, sensexWeight: 1.3 },

  // Additional Listed Indian Banks (Module 6: Banking Intelligence)
  { symbol: 'BANKBARODA', nseTicker: 'BANKBARODA.NS', bseTicker: 'BANKBARODA.BO', name: 'Bank of Baroda', sector: 'Banking', industry: 'Public Sector Bank', niftyWeight: 0, bankNiftyWeight: 3.1, isPsuBank: true },
  { symbol: 'CANBK', nseTicker: 'CANBK.NS', bseTicker: 'CANBK.BO', name: 'Canara Bank', sector: 'Banking', industry: 'Public Sector Bank', niftyWeight: 0, bankNiftyWeight: 2.2, isPsuBank: true },
  { symbol: 'PNB', nseTicker: 'PNB.NS', bseTicker: 'PNB.BO', name: 'Punjab National Bank', sector: 'Banking', industry: 'Public Sector Bank', niftyWeight: 0, bankNiftyWeight: 2.4, isPsuBank: true },
  { symbol: 'UNIONBANK', nseTicker: 'UNIONBANK.NS', bseTicker: 'UNIONBANK.BO', name: 'Union Bank of India', sector: 'Banking', industry: 'Public Sector Bank', niftyWeight: 0, bankNiftyWeight: 0, isPsuBank: true },
  { symbol: 'IDFCFIRSTB', nseTicker: 'IDFCFIRSTB.NS', bseTicker: 'IDFCFIRSTB.BO', name: 'IDFC First Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 0, bankNiftyWeight: 1.6, isPrivateBank: true },
  { symbol: 'FEDERALBNK', nseTicker: 'FEDERALBNK.NS', bseTicker: 'FEDERALBNK.BO', name: 'Federal Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 0, bankNiftyWeight: 2.4, isPrivateBank: true },
  { symbol: 'AUBANK', nseTicker: 'AUBANK.NS', bseTicker: 'AUBANK.BO', name: 'AU Small Finance Bank Ltd', sector: 'Banking', industry: 'Small Finance Bank', niftyWeight: 0, bankNiftyWeight: 2.2, isPrivateBank: true },
  { symbol: 'YESBANK', nseTicker: 'YESBANK.NS', bseTicker: 'YESBANK.BO', name: 'Yes Bank Ltd', sector: 'Banking', industry: 'Private Sector Bank', niftyWeight: 0, bankNiftyWeight: 0, isPrivateBank: true }
];

// Dynamic runtime catalogue state (updated automatically from NSE official APIs when available)
const dynamicIndexMap = new Map<string, IndianIndexDefinition>(
  INITIAL_INDIAN_INDEX_CATALOG.map(idx => [idx.id, { ...idx }])
);

const dynamicConstituentsMap = new Map<string, ConstituentDefinition>(
  INDIAN_CONSTITUENTS_CATALOG.map(c => [c.symbol, { ...c }])
);

export function getIndexCatalog(): IndianIndexDefinition[] {
  return Array.from(dynamicIndexMap.values()).filter(i => i.active);
}

export function getIndexById(id: string): IndianIndexDefinition | undefined {
  return dynamicIndexMap.get(id.toUpperCase());
}

export function getNifty50Constituents(): ConstituentDefinition[] {
  return Array.from(dynamicConstituentsMap.values()).filter(c => c.niftyWeight > 0);
}

export function getBankingConstituents(): ConstituentDefinition[] {
  return Array.from(dynamicConstituentsMap.values()).filter(c => c.sector === 'Banking');
}

export function getAllConstituents(): ConstituentDefinition[] {
  return Array.from(dynamicConstituentsMap.values());
}

export function mergeDynamicNseIndices(nseRows: Array<{ index: string; key?: string }>): void {
  if (!Array.isArray(nseRows) || nseRows.length === 0) return;
  for (const row of nseRows) {
    const rawName = String(row.index || '').trim();
    if (!rawName) continue;
    const existing = Array.from(dynamicIndexMap.values()).find(
      i => i.nseName?.toUpperCase() === rawName.toUpperCase() || i.name.toUpperCase() === rawName.toUpperCase()
    );
    if (existing) {
      existing.active = true;
      continue;
    }
    const cleanId = rawName.toUpperCase().replace(/[^A-Z0-9]+/g, '');
    if (!cleanId) continue;
    const cat =
      row.key?.toUpperCase().includes('SECTOR') ? 'SECTORAL'
      : row.key?.toUpperCase().includes('THEMATIC') ? 'THEMATIC'
      : rawName.toUpperCase().includes('VIX') ? 'VOLATILITY'
      : 'BROAD';
    dynamicIndexMap.set(cleanId, {
      id: cleanId,
      name: rawName,
      nseName: rawName,
      exchange: 'NSE',
      category: cat,
      yahooTicker: `${rawName.replace(/\s+/g, '_')}.NS`,
      tvSymbol: `NSE:${cleanId}`,
      active: true
    });
  }
}

export function updateConstituentWeightsFromNse(
  indexId: 'NIFTY50' | 'BANKNIFTY' | 'FINNIFTY',
  rows: Array<{ symbol: string; ffmc?: number }>
): void {
  const validRows = rows.filter(r => r.symbol && Number(r.ffmc) > 0);
  if (validRows.length === 0) return;
  const totalFfmc = validRows.reduce((s, r) => s + Number(r.ffmc || 0), 0);
  if (totalFfmc <= 0) return;

  for (const row of validRows) {
    const sym = row.symbol.trim().toUpperCase();
    const weightPct = Number(((Number(row.ffmc) / totalFfmc) * 100).toFixed(2));
    const existing = dynamicConstituentsMap.get(sym);
    if (existing) {
      if (indexId === 'NIFTY50') existing.niftyWeight = weightPct;
      if (indexId === 'BANKNIFTY') existing.bankNiftyWeight = weightPct;
      if (indexId === 'FINNIFTY') existing.finniftyWeight = weightPct;
    } else {
      dynamicConstituentsMap.set(sym, {
        symbol: sym,
        nseTicker: `${sym}.NS`,
        bseTicker: `${sym}.BO`,
        name: sym,
        sector: 'Other',
        industry: 'Equity',
        niftyWeight: indexId === 'NIFTY50' ? weightPct : 0,
        bankNiftyWeight: indexId === 'BANKNIFTY' ? weightPct : undefined,
        finniftyWeight: indexId === 'FINNIFTY' ? weightPct : undefined
      });
    }
  }
}

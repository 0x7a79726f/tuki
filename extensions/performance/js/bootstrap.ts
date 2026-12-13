import { defineGlobal } from 'tuki:core/bootstrap';
import {
    performance,
    Performance,
    PerformanceEntry,
    PerformanceMark,
    PerformanceMeasure,
    PerformanceObserver,
    PerformanceObserverEntryList,
} from 'tuki:performance/mod';

defineGlobal('performance', performance);
defineGlobal('Performance', Performance);
defineGlobal('PerformanceEntry', PerformanceEntry);
defineGlobal('PerformanceMark', PerformanceMark);
defineGlobal('PerformanceMeasure', PerformanceMeasure);
defineGlobal('PerformanceObserver', PerformanceObserver);
defineGlobal('PerformanceObserverEntryList', PerformanceObserverEntryList);
